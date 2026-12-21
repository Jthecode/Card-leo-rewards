/**
 * Card Leo Rewards
 * Path: lib/member-entitlements.js
 *
 * Server-side member authentication and eligibility.
 *
 * Supports:
 * - Saved Card Leo sessions
 * - Supabase verified bearer authentication
 * - Regular memberships
 * - Verified lifetime Founder memberships
 * - Access Perks eligibility
 * - Referral and recruiting eligibility
 * - Legacy payment_pending signup reconciliation
 *
 * Founder access requires verified payment and reservation records.
 *
 * Never use request-body data as a trusted member record.
 */

import { timingSafeEqual } from "node:crypto";

import {
  PROGRAM_RULES,
  MEMBERSHIP_TYPES,
  US_STATE_CODES,
} from "./program-rules.js";

/* ============================================================
   STATUS DEFINITIONS
============================================================ */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACTIVE = new Set([
  "active",
  "activated",
  "approved",
  "paid",
  "current",
  "complete",
  "completed",
  "succeeded",
  "auto_approved",
]);

const PAID = new Set([
  "paid",
  "active",
  "current",
  "complete",
  "completed",
  "succeeded",
]);

const UNPAID = new Set([
  "unpaid",
  "past_due",
  "pending",
  "payment_pending",
  "pending_payment",
  "requires_payment",
  "payment_failed",
  "failed",
  "incomplete",
  "inactive",
  "expired",
  "canceled",
  "cancelled",
  "suspended",
  "paused",
]);

const STALE_ENROLLMENT_STATUSES = new Set([
  "payment_pending",
  "pending_payment",
]);

const ACCOUNT_BLOCKS = new Set([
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
  "cancelled",
]);

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

const status = (value) =>
  text(value).toLowerCase();

function keyText(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }

  return text(value);
}

/* ============================================================
   ERRORS
============================================================ */

export class MemberAccessError extends Error {
  constructor(httpStatus, code, message) {
    super(message);

    this.name = "MemberAccessError";
    this.status = httpStatus;
    this.code = code;
  }
}

function unauthorized() {
  return new MemberAccessError(
    401,
    "MEMBER_LOGIN_REQUIRED",
    "Please sign in to your Card Leo account."
  );
}

function unavailable() {
  return new MemberAccessError(
    503,
    "MEMBER_ACCESS_UNAVAILABLE",
    "Unable to verify your membership right now."
  );
}

/* ============================================================
   REQUEST HEADERS
============================================================ */

function header(req, key) {
  const headers = req?.headers;

  const alternative = {
    authorization: "Authorization",
    cookie: "Cookie",
    origin: "Origin",
    "sec-fetch-site": "Sec-Fetch-Site",
  }[key];

  if (key === "authorization") {
    if (
      headers?.authorization != null &&
      headers?.Authorization != null
    ) {
      throw unauthorized();
    }

    if (Array.isArray(req?.rawHeaders)) {
      let count = 0;

      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (String(req.rawHeaders[i]).toLowerCase() === key) {
          count += 1;
        }
      }

      if (count > 1) {
        throw unauthorized();
      }
    }
  }

  return typeof headers?.get === "function"
    ? headers.get(key)
    : headers?.[key] ?? headers?.[alternative];
}

/* ============================================================
   COOKIE PARSING
============================================================ */

function cookiesFrom(req, env) {
  const cookies = Object.create(null);

  const relevant = new Set([
    text(env.SESSION_COOKIE_NAME),
    "cardleo_session",
    "cardleo_auth",
    "cardleo_session_token",
  ]);

  const raw = header(req, "cookie");

  if (typeof raw !== "string") {
    return cookies;
  }

  if (raw.length > 32768) {
    throw unauthorized();
  }

  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");

    if (separator < 1) {
      continue;
    }

    const name = part.slice(0, separator).trim();

    if (!relevant.has(name)) {
      continue;
    }

    if (Object.hasOwn(cookies, name)) {
      throw unauthorized();
    }

    try {
      cookies[name] = decodeURIComponent(
        part.slice(separator + 1).trim()
      );
    } catch {
      throw unauthorized();
    }
  }

  return cookies;
}

function cookieSession(req, env) {
  const cookies = cookiesFrom(req, env);

  const names = [
    ...new Set(
      [
        text(env.SESSION_COOKIE_NAME),
        "cardleo_session",
        "cardleo_auth",
      ].filter(Boolean)
    ),
  ];

  const value = names
    .map((name) => cookies[name])
    .find(Boolean);

  if (!value || value.length > 12000) {
    throw unauthorized();
  }

  let payload;

  try {
    payload = JSON.parse(
      value.startsWith("{")
        ? value
        : Buffer.from(value, "base64url").toString("utf8")
    );
  } catch {
    throw unauthorized();
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    throw unauthorized();
  }

  const id = text(
    payload.signup_id ||
      payload.signupId ||
      payload.member_id ||
      payload.memberId ||
      payload.id
  );

  const embeddedToken = text(
    payload.token ||
      payload.sessionToken ||
      payload.session_token
  );

  const separateToken = text(
    cookies.cardleo_session_token
  );

  if (
    separateToken &&
    embeddedToken &&
    separateToken !== embeddedToken
  ) {
    throw unauthorized();
  }

  const token = separateToken || embeddedToken;

  if (
    !UUID.test(id) ||
    !token ||
    token.length > 1024
  ) {
    throw unauthorized();
  }

  return {
    id: id.toLowerCase(),
    token,
  };
}

/* ============================================================
   STORED SESSION VERIFICATION
============================================================ */

function verifySavedSession(member, token, now) {
  const tokenColumn = [
    "session_token",
    "auth_token",
    "login_token",
    "portal_token",
  ].find((key) => Object.hasOwn(member, key));

  if (
    !tokenColumn ||
    !Object.hasOwn(member, "session_expires_at")
  ) {
    throw new MemberAccessError(
      503,
      "MEMBER_SESSION_NOT_CONFIGURED",
      "Secure member session storage needs configuration."
    );
  }

  const saved = text(member[tokenColumn]);

  const expires = Date.parse(
    member.session_expires_at
  );

  if (
    !saved ||
    saved.length > 1024 ||
    !Number.isFinite(expires) ||
    expires <= now
  ) {
    throw unauthorized();
  }

  const providedBuffer = Buffer.from(token, "utf8");
  const savedBuffer = Buffer.from(saved, "utf8");

  if (
    providedBuffer.length !== savedBuffer.length ||
    !timingSafeEqual(providedBuffer, savedBuffer)
  ) {
    throw unauthorized();
  }
}

/* ============================================================
   COOKIE ORIGIN PROTECTION
============================================================ */

function checkCookieRequestOrigin(req, env) {
  if (
    ["GET", "HEAD"].includes(
      String(req?.method || "").toUpperCase()
    )
  ) {
    return;
  }

  const origins = new Set([
    "https://cardleorewards.com",
    "https://www.cardleorewards.com",
  ]);

  for (const value of [
    env.CARDLEO_SITE_URL,
    env.APP_BASE_URL,
  ]) {
    if (!value) {
      continue;
    }

    try {
      const url = new URL(value);

      if (
        url.protocol === "https:" ||
        (
          env.NODE_ENV === "development" &&
          url.protocol === "http:" &&
          url.hostname === "localhost"
        )
      ) {
        origins.add(url.origin);
      }
    } catch {
      // Ignore invalid optional configuration.
    }
  }

  const origin = header(req, "origin");
  const fetchSite = header(req, "sec-fetch-site");

  if (
    typeof origin === "string" &&
    origins.has(origin)
  ) {
    return;
  }

  if (!origin && fetchSite === "same-origin") {
    return;
  }

  throw new MemberAccessError(
    403,
    "MEMBER_ORIGIN_NOT_ALLOWED",
    "This request must come from the Card Leo website."
  );
}

/* ============================================================
   FOUNDER PAYMENT VERIFICATION
============================================================ */

function founderIsVerified(
  member,
  founder,
  payment,
  reservation,
  now
) {
  if (!founder || !payment || !reservation) {
    return false;
  }

  const paidAt = Date.parse(payment.paid_at);
  const activatedAt = Date.parse(founder.activated_at);
  const reservedAt = Date.parse(reservation.created_at);
  const reservationPaidAt = Date.parse(reservation.paid_at);

  return Boolean(
    founder.signup_id === member.id &&
    founder.payment_id === payment.id &&
    founder.reservation_id === reservation.id &&

    reservation.signup_id === member.id &&
    payment.signup_id === member.id &&

    payment.payment_kind === "founder" &&
    payment.status === "paid" &&
    payment.currency === PROGRAM_RULES.currency &&

    Number(payment.expected_cents) ===
      PROGRAM_RULES.founder.purchaseCents &&

    Number(payment.collected_cents) ===
      PROGRAM_RULES.founder.purchaseCents &&

    payment.refunded_cents != null &&
    Number(payment.refunded_cents) === 0 &&

    Number(founder.purchase_cents) ===
      PROGRAM_RULES.founder.purchaseCents &&

    reservation.status === "paid" &&

    founder.state_code === reservation.state_code &&

    text(payment.stripe_checkout_session_id) !== "" &&

    payment.stripe_checkout_session_id ===
      reservation.stripe_checkout_session_id &&

    founder.seat_number === reservation.seat_number &&

    US_STATE_CODES.includes(founder.state_code) &&

    Number.isInteger(founder.seat_number) &&

    founder.seat_number >= 1 &&

    founder.seat_number <=
      PROGRAM_RULES.founder.maximumPerState &&

    Number.isFinite(paidAt) &&
    paidAt <= now + 300000 &&

    Number.isFinite(activatedAt) &&
    activatedAt <= now + 300000 &&
    activatedAt >= paidAt - 300000 &&

    Number.isFinite(reservedAt) &&
    paidAt >= reservedAt - 300000 &&

    Number.isFinite(reservationPaidAt) &&

    Math.abs(reservationPaidAt - paidAt) <= 300000
  );
}

/* ============================================================
   MEMBERSHIP ELIGIBILITY
============================================================ */

function buildContext(
  member,
  founder,
  payment,
  reservation,
  now
) {
  const signupStatus = status(member.status);

  const paymentStatus = status(
    member.payment_status
  );

  const membershipStatus = status(
    member.membership_status
  );

  const accountStatus = status(
    member.account_status
  );

  const approvalStatus = status(
    member.approval_status
  );

  const accountBlocked = [
    signupStatus,
    accountStatus,
    approvalStatus,
  ].some((value) => ACCOUNT_BLOCKS.has(value));

  const isFounder = Boolean(founder);

  const purchaseVerified = founderIsVerified(
    member,
    founder,
    payment,
    reservation,
    now
  );

  let active = false;
  let reason;
  let staleEnrollmentStatus = false;

  if (accountBlocked) {
    reason = "ACCOUNT_BLOCKED";

  } else if (isFounder) {
    // Lifetime access requires a verified Founder purchase.

    active =
      purchaseVerified &&
      founder.status === "active";

    reason = active
      ? "LIFETIME_FOUNDER_ACTIVE"
      : founder.status !== "active"
        ? "FOUNDER_MEMBERSHIP_NOT_ACTIVE"
        : "FOUNDER_PAYMENT_NOT_VERIFIED";

  } else {
    /*
     * Legacy signup reconciliation.
     *
     * A stale general signup status may remain payment_pending
     * after the billing webhook has recorded payment and
     * membership activation.
     *
     * Explicit account blocks remain enforced.
     * Pending or failed payment does not qualify.
     */

    staleEnrollmentStatus =
      STALE_ENROLLMENT_STATUSES.has(signupStatus) &&

      paymentStatus === "paid" &&

      membershipStatus === "active" &&

      !UNPAID.has(accountStatus) &&

      !UNPAID.has(approvalStatus);

    const effectiveSignupStatus =
      staleEnrollmentStatus
        ? "active"
        : signupStatus;

    const paymentConfirmed = PAID.has(
      paymentStatus
    );

    const membershipConfirmed =
      ACTIVE.has(effectiveSignupStatus) ||
      ACTIVE.has(membershipStatus);

    const hasUnpaidStatus = [
      effectiveSignupStatus,
      membershipStatus,
      paymentStatus,
    ].some((value) => UNPAID.has(value));

    active =
      paymentConfirmed &&
      membershipConfirmed &&
      !hasUnpaidStatus;

    reason = active
      ? "REGULAR_MEMBERSHIP_ACTIVE"
      : "MEMBERSHIP_PAYMENT_REQUIRED";
  }

  /* ==========================================================
     SERVER-SIDE MEMBER SNAPSHOT
  ========================================================== */

  const memberSafe = Object.freeze({
    id: member.id,

    first_name: text(member.first_name),

    last_name: text(member.last_name),

    email: text(member.email),

    state: isFounder
      ? founder.state_code
      : text(member.state),

    // Preserve actual saved statuses for concurrency checks.
    status: signupStatus,

    payment_status: paymentStatus,

    membership_status: membershipStatus,

    approval_status: approvalStatus,

    account_status: accountStatus,

    referral_code: text(member.referral_code),

    access_member_identifier: text(
      member.access_member_identifier ||
      member.member_customer_identifier
    ),

    member_customer_identifier: text(
      member.member_customer_identifier
    ),

    access_member_key: keyText(
      member.access_member_key
    ),

    access_member_status: text(
      member.access_member_status
    ),

    access_perks_ready:
      member.access_perks_ready === true,
  });

  /* ==========================================================
     ENTITLEMENTS
  ========================================================== */

  const entitlements = Object.freeze({
    membershipType: isFounder
      ? MEMBERSHIP_TYPES.FOUNDER
      : MEMBERSHIP_TYPES.REGULAR,

    membershipActive: active,

    isLifetimeFounder:
      isFounder &&
      purchaseVerified &&
      founder.status === "active",

    founderState: isFounder
      ? founder.state_code
      : null,

    founderSeatNumber: isFounder
      ? founder.seat_number
      : null,

    canAccessPortal: !accountBlocked,

    canUseBenefits: active,

    canRecruit: active,

    canEarnReferralRewards: active,

    canEarnRecruitmentBonuses: active,

    payoutMembershipEligible: active,

    requiresMonthlyPayment: !isFounder,

    monthlyChargeCents: isFounder
      ? 0
      : PROGRAM_RULES.regular.monthlyCents,

    reason,

    /*
     * Internal eligibility diagnostics.
     *
     * These flags do not grant access.
     * Use them in authorized server-side diagnostics.
     */

    eligibilityChecks: Object.freeze({
      accountBlocked,

      isFounder,

      founderPurchaseVerified:
        isFounder && purchaseVerified,

      founderRecordActive:
        isFounder && founder.status === "active",

      legacySignupStatusReconciled:
        staleEnrollmentStatus,

      paymentStatusPaid:
        paymentStatus === "paid",

      membershipStatusActive:
        membershipStatus === "active",

      benefitsEligible: active,
    }),

    payoutRequirements: Object.freeze({
      minimumHoldDays:
        PROGRAM_RULES.payout.minimumHoldDays,

      minimumQualifyingPersonalRecruits:
        PROGRAM_RULES.payout
          .minimumQualifyingPersonalRecruits,

      awardVerificationRequired: true,

      databasePayoutChecksRequired: true,
    }),
  });

  return Object.freeze({
    member: memberSafe,
    entitlements,
  });
}

/* ============================================================
   DATABASE DEADLINE
============================================================ */

async function withDeadline(promise, timeoutMs) {
  let timer;

  try {
    return await Promise.race([
      Promise.resolve(promise),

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

/* ============================================================
   MEMBER ENTITLEMENTS SERVICE
============================================================ */

export function createMemberEntitlements({
  env = process.env,

  getClient = async () =>
    (await import("./supabase-admin.js"))
      .supabaseAdmin,

  now = () => Date.now(),

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid membership lookup timeout."
    );
  }

  /* ==========================================================
     DATABASE LOOKUP
  ========================================================== */

  async function readOne(
    client,
    table,
    key,
    value
  ) {
    const result = await withDeadline(
      client
        .from(table)
        .select("*")
        .eq(key, value)
        .maybeSingle()
        .abortSignal(
          AbortSignal.timeout(timeoutMs)
        ),
      timeoutMs
    );

    if (result.error) {
      throw unavailable();
    }

    return result.data;
  }

  /* ==========================================================
     BUILD VERIFIED MEMBER CONTEXT
  ========================================================== */

  async function contextFor(client, member) {
    const founder = await readOne(
      client,
      "clr_founder_memberships",
      "signup_id",
      member.id
    );

    let payment = null;
    let reservation = null;

    if (founder) {
      [payment, reservation] = await Promise.all([
        readOne(
          client,
          "clr_payments",
          "id",
          founder.payment_id
        ),

        readOne(
          client,
          "clr_founder_reservations",
          "id",
          founder.reservation_id
        ),
      ]);
    }

    const timestamp = now();

    if (!Number.isFinite(timestamp)) {
      throw unavailable();
    }

    return buildContext(
      member,
      founder,
      payment,
      reservation,
      timestamp
    );
  }

  /* ==========================================================
     TRUSTED SERVER LOOKUP
  ========================================================== */

  async function getMemberEntitlements(signupId) {
    try {
      if (!UUID.test(text(signupId))) {
        throw unauthorized();
      }

      const client = await withDeadline(
        getClient(),
        timeoutMs
      );

      const member = await readOne(
        client,
        "signups",
        "id",
        signupId
      );

      if (!member) {
        throw unauthorized();
      }

      return await contextFor(
        client,
        member
      );

    } catch (error) {
      if (error instanceof MemberAccessError) {
        throw error;
      }

      throw unavailable();
    }
  }

  /* ==========================================================
     AUTHENTICATED MEMBER
  ========================================================== */

  async function getAuthenticatedMember(req) {
    try {
      const authorization = header(
        req,
        "authorization"
      );

      let session;

      if (authorization == null) {
        session = cookieSession(req, env);

      } else if (
        typeof authorization !== "string" ||
        authorization.length > 10000 ||
        !/^Bearer[ \t]+([^\s,]+)$/i.test(
          authorization
        )
      ) {
        throw unauthorized();
      }

      const client = await withDeadline(
        getClient(),
        timeoutMs
      );

      let member;
      let source;

      /* ======================================================
         SUPABASE BEARER AUTHENTICATION
      ====================================================== */

      if (authorization != null) {
        const token =
          /^Bearer[ \t]+([^\s,]+)$/i.exec(
            authorization
          )[1];

        const result = await withDeadline(
          client.auth.getUser(token),
          timeoutMs
        );

        if (result.error) {
          if (
            Number(result.error.status) >= 500 ||
            result.error.name ===
              "AuthRetryableFetchError"
          ) {
            throw unavailable();
          }

          throw unauthorized();
        }

        const user = result.data?.user;

        if (
          !user?.id ||
          !user.email_confirmed_at ||
          user.is_anonymous === true ||
          user.deleted_at ||
          (
            user.banned_until &&
            !(
              Date.parse(user.banned_until) <= now()
            )
          )
        ) {
          throw unauthorized();
        }

        const linked = await withDeadline(
          client
            .from("signups")
            .select("*")
            .eq("portal_user_id", user.id)
            .limit(2)
            .abortSignal(
              AbortSignal.timeout(timeoutMs)
            ),
          timeoutMs
        );

        if (linked.error) {
          throw unavailable();
        }

        if (
          !Array.isArray(linked.data) ||
          linked.data.length !== 1
        ) {
          throw unauthorized();
        }

        member = linked.data[0];

        if (member.portal_user_id !== user.id) {
          throw unauthorized();
        }

        source = "supabase_bearer";

      } else {
        /* ====================================================
           SAVED CARD LEO SESSION
        ==================================================== */

        member = await readOne(
          client,
          "signups",
          "id",
          session.id
        );

        if (!member) {
          throw unauthorized();
        }

        verifySavedSession(
          member,
          session.token,
          now()
        );

        checkCookieRequestOrigin(
          req,
          env
        );

        source = "saved_member_session";
      }

      const context = await contextFor(
        client,
        member
      );

      return Object.freeze({
        ...context,
        authenticationSource: source,
      });

    } catch (error) {
      if (error instanceof MemberAccessError) {
        throw error;
      }

      throw unavailable();
    }
  }

  /* ==========================================================
     CAPABILITY AUTHORIZATION
  ========================================================== */

  async function requireMember(
    req,
    res,
    {
      capability = "account",
    } = {}
  ) {
    if (
      res.headersSent ||
      res.writableEnded
    ) {
      return null;
    }

    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    try {
      if (
        ![
          "account",
          "benefits",
          "recruiting",
        ].includes(capability)
      ) {
        throw new MemberAccessError(
          500,
          "MEMBER_ACCESS_CONFIGURATION_ERROR",
          "Member access is not configured correctly."
        );
      }

      const context =
        await getAuthenticatedMember(req);

      const allowed =
        capability === "account"
          ? context.entitlements.canAccessPortal
          : capability === "benefits"
            ? context.entitlements.canUseBenefits
            : context.entitlements.canRecruit;

      if (!allowed) {
        throw new MemberAccessError(
          403,
          context.entitlements.reason,
          "Your membership does not currently allow this action."
        );
      }

      return context;

    } catch (error) {
      const failure =
        error instanceof MemberAccessError
          ? error
          : unavailable();

      if (
        !res.headersSent &&
        !res.writableEnded
      ) {
        res.status(failure.status).json({
          ok: false,
          success: false,
          code: failure.code,
          message: failure.message,
        });
      }

      return null;
    }
  }

  return Object.freeze({
    getMemberEntitlements,
    getAuthenticatedMember,
    requireMember,
  });
}

/* ============================================================
   DEFAULT SERVICE EXPORTS
============================================================ */

const defaultService =
  createMemberEntitlements();

export const getMemberEntitlements =
  defaultService.getMemberEntitlements;

export const getAuthenticatedMember =
  defaultService.getAuthenticatedMember;

export const requireMember =
  defaultService.requireMember;

export default getMemberEntitlements;