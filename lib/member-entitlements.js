/**
 * Card Leo Rewards — File 5: server-side member access.
 *
 * Uses saved member sessions or a Supabase-verified bearer token.
 * Founder access requires the verified payment/reservation records
 * from Files 2–3.
 *
 * Import only from server API code.
 * Never pass request-body data as a member record.
 */

import { timingSafeEqual } from "node:crypto";

import {
  PROGRAM_RULES,
  MEMBERSHIP_TYPES,
  US_STATE_CODES,
} from "./program-rules.js";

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

// Older enrollment flows may leave the general signup status pending
// after the verified billing flow has recorded payment and activation.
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
  typeof value === "string" ? value.trim() : "";

const status = (value) =>
  text(value).toLowerCase();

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

      for (
        let i = 0;
        i < req.rawHeaders.length;
        i += 2
      ) {
        if (
          String(req.rawHeaders[i]).toLowerCase() === key
        ) {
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

    const name = part
      .slice(0, separator)
      .trim();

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
        : Buffer.from(
            value,
            "base64url"
          ).toString("utf8")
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

  const token =
    separateToken || embeddedToken;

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

function verifySavedSession(member, token, now) {
  /*
   * A present canonical column is authoritative,
   * including a revoked/null value.
   */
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

  const providedBuffer = Buffer.from(
    token,
    "utf8"
  );

  const savedBuffer = Buffer.from(
    saved,
    "utf8"
  );

  if (
    providedBuffer.length !== savedBuffer.length ||
    !timingSafeEqual(
      providedBuffer,
      savedBuffer
    )
  ) {
    throw unauthorized();
  }
}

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
          url.hostname === "localhost"
        )
      ) {
        origins.add(url.origin);
      }
    } catch {
      // Ignore malformed optional origins.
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

  if (
    !origin &&
    fetchSite === "same-origin"
  ) {
    return;
  }

  throw new MemberAccessError(
    403,
    "MEMBER_ORIGIN_NOT_ALLOWED",
    "This request must come from the Card Leo website."
  );
}

function founderIsVerified(
  member,
  founder,
  payment,
  reservation,
  now
) {
  const paidAt = Date.parse(
    payment?.paid_at
  );

  const activatedAt = Date.parse(
    founder?.activated_at
  );

  const reservedAt = Date.parse(
    reservation?.created_at
  );

  const reservationPaidAt = Date.parse(
    reservation?.paid_at
  );

  return Boolean(
    founder &&
    payment &&
    reservation &&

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

    founder.state_code ===
      reservation.state_code &&

    text(payment.stripe_checkout_session_id) !== "" &&

    payment.stripe_checkout_session_id ===
      reservation.stripe_checkout_session_id &&

    founder.seat_number ===
      reservation.seat_number &&

    US_STATE_CODES.includes(
      founder.state_code
    ) &&

    Number.isInteger(
      founder.seat_number
    ) &&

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

    Math.abs(
      reservationPaidAt - paidAt
    ) <= 300000
  );
}

function buildContext(
  member,
  founder,
  payment,
  reservation,
  now
) {
  const accountBlocked = [
    member.status,
    member.account_status,
    member.approval_status,
  ].some((value) =>
    ACCOUNT_BLOCKS.has(status(value))
  );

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

  if (accountBlocked) {
    reason = "ACCOUNT_BLOCKED";
  } else if (isFounder) {
    active =
      purchaseVerified &&
      founder.status === "active";

    reason = active
      ? "LIFETIME_FOUNDER_ACTIVE"
      : founder.status !== "active"
        ? "FOUNDER_MEMBERSHIP_NOT_ACTIVE"
        : "FOUNDER_PAYMENT_NOT_VERIFIED";
  } else {
    const signupStatus = status(member.status);
    const paymentStatus = status(member.payment_status);
    const membershipStatus = status(member.membership_status);

    // Only reconcile the legacy signup-status conflict when the
    // server-owned payment and membership columns both confirm activation.
    // A pending, failed or inactive payment/membership remains ineligible.
    const staleEnrollmentStatus =
      STALE_ENROLLMENT_STATUSES.has(signupStatus) &&
      paymentStatus === "paid" &&
      membershipStatus === "active" &&
      !UNPAID.has(status(member.account_status)) &&
      !UNPAID.has(status(member.approval_status));

    const effectiveSignupStatus = staleEnrollmentStatus
      ? "active"
      : signupStatus;

    active =
      PAID.has(paymentStatus) &&
      (
        ACTIVE.has(effectiveSignupStatus) ||
        ACTIVE.has(membershipStatus)
      ) &&
      ![
        effectiveSignupStatus,
        membershipStatus,
        paymentStatus,
      ].some((value) => UNPAID.has(value));

    reason = active
      ? "REGULAR_MEMBERSHIP_ACTIVE"
      : "MEMBERSHIP_PAYMENT_REQUIRED";
  }

  const memberSafe = Object.freeze({
    id: member.id,

    first_name: text(
      member.first_name
    ),

    last_name: text(
      member.last_name
    ),

    email: text(
      member.email
    ),

    state: isFounder
      ? founder.state_code
      : text(member.state),

    status: status(
      member.status
    ),

    payment_status: status(
      member.payment_status
    ),

    membership_status: status(
      member.membership_status
    ),

    // Preserve saved status values for downstream concurrency checks.
    approval_status: status(
      member.approval_status
    ),

    account_status: status(
      member.account_status
    ),

    referral_code: text(
      member.referral_code
    ),

    access_member_identifier: text(
      member.access_member_identifier ||
      member.member_customer_identifier
    ),

    // The provider-issued member key and customer identifier are distinct.
    // This context is for authenticated server-side API code.
    access_member_key: text(
      typeof member.access_member_key === "number"
        ? String(member.access_member_key)
        : member.access_member_key
    ),

    access_member_status: text(
      member.access_member_status
    ),

    access_perks_ready:
      member.access_perks_ready === true,
  });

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

async function withDeadline(
  promise,
  timeoutMs
) {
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

  /*
   * For trusted server jobs/webhooks only.
   *
   * Public APIs authenticate the request with getAuthenticatedMember.
   * They must not accept a caller-selected member ID.
   */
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

        if (
          member.portal_user_id !== user.id
        ) {
          throw unauthorized();
        }

        source = "supabase_bearer";
      } else {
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

      return Object.freeze({
        ...await contextFor(
          client,
          member
        ),

        authenticationSource: source,
      });
    } catch (error) {
      if (error instanceof MemberAccessError) {
        throw error;
      }

      throw unavailable();
    }
  }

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

const defaultService =
  createMemberEntitlements();

export const getMemberEntitlements =
  defaultService.getMemberEntitlements;

export const getAuthenticatedMember =
  defaultService.getAuthenticatedMember;

export const requireMember =
  defaultService.requireMember;

export default getMemberEntitlements;