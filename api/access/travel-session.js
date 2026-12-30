/**
 * api/access/travel-session.js
 *
 * Card Leo Rewards
 * Access Travel SDK Session
 *
 * POST /api/access/travel-session
 *
 * Travel uses its own environment configuration.
 * Benefits and member enrollment remain independent.
 *
 * Required environment variables:
 *
 * ACCESS_TRAVEL_API_KEY
 * ACCESS_TRAVEL_ENVIRONMENT
 *
 * Optional environment variables:
 *
 * ACCESS_TRAVEL_AUTH_URL
 * CARDLEO_SITE_URL
 * APP_BASE_URL
 *
 * Supported Travel environments:
 *
 * stage
 * production
 *
 * Never expose the permanent Travel API key
 * to the browser or member portal.
 */

export function createTravelSessionHandler({
  fetchImpl = (...args) => globalThis.fetch(...args),
  env = process.env,
} = {}) {

  /* ============================================================
     DEFAULT CONFIGURATION
  ============================================================ */

  const DEFAULT_ACCESS_ENVIRONMENT = "stage";

  const DEFAULT_STAGE_TRAVEL_AUTH_URL =
    "https://auth.adcrws-stage.com/api/v1/tokens";

  const DEFAULT_PRODUCTION_TRAVEL_AUTH_URL =
    "https://auth.adcrws.com/api/v1/tokens";

  const DEFAULT_SITE_URL =
    "https://cardleorewards.com";

  const MEMBER_LOOKUP_TIMEOUT_MS = 10000;

  const TRAVEL_AUTH_TIMEOUT_MS = 15000;

  /* ============================================================
     MEMBERSHIP STATUS RULES
  ============================================================ */

  const BLOCKED_STATUSES = new Set([
    "unpaid",
    "past_due",
    "payment_failed",
    "failed",
    "canceled",
    "cancelled",
    "suspended",
    "inactive",
    "disabled",
    "paused",
    "denied",
    "closed",
    "expired",
    "incomplete",
    "incomplete_expired",
    "payment_pending",
    "pending_payment",
    "requires_payment",
  ]);

  const ACTIVE_STATUSES = new Set([
    "active",
    "trialing",
    "paid",
    "approved",
    "current",
    "complete",
    "completed",
    "succeeded",
    "activated",
    "auto_approved",
  ]);

  const PAID_STATUSES = new Set([
    "paid",
    "active",
    "current",
    "complete",
    "completed",
    "succeeded",
  ]);

  /* ============================================================
     GENERAL HELPERS
  ============================================================ */

  function normalizeString(value) {
    return String(value ?? "").trim();
  }

  function normalizeStatus(value) {
    return normalizeString(value).toLowerCase();
  }

  function isObject(value) {
    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function getEnv(name, fallback = "") {
    return normalizeString(
      env[name] ?? fallback
    );
  }

  function getHeader(req, name) {
    const value = req?.headers?.[name];

    return normalizeString(
      Array.isArray(value)
        ? value[0]
        : value
    );
  }

  function createError(
    message,
    code,
    status = 500
  ) {
    const error = new Error(message);

    error.code = code;
    error.status = status;

    return error;
  }

  function unwrapResponse(payload) {
    return isObject(payload?.data)
      ? payload.data
      : payload;
  }

  /* ============================================================
     RESPONSE HELPERS
  ============================================================ */

  function sendJson(res, status, body) {
    res.statusCode = status;

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    return res.end(
      JSON.stringify(body)
    );
  }

  function sendFailure(
    res,
    status,
    code,
    message
  ) {
    return sendJson(res, status, {
      ok: false,
      success: false,
      error: code,
      code,
      message,
    });
  }

  /* ============================================================
     PRIVATE RESPONSE HEADERS
  ============================================================ */

  function setPrivateHeaders(res) {
    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Pragma",
      "no-cache"
    );

    res.setHeader(
      "Expires",
      "0"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization, Origin"
    );

    res.setHeader(
      "X-Content-Type-Options",
      "nosniff"
    );

    res.setHeader(
      "Referrer-Policy",
      "no-referrer"
    );
  }

  /* ============================================================
     CARD LEO WEBSITE CONFIGURATION
  ============================================================ */

  function parseConfiguredOrigin(value) {
    let url;

    try {
      url = new URL(value);
    } catch {
      throw createError(
        "Card Leo site URL is not configured correctly.",
        "CARDLEO_SITE_URL_INVALID",
        503
      );
    }

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      throw createError(
        "Card Leo site URL must use HTTPS without embedded credentials.",
        "CARDLEO_SITE_URL_INVALID",
        503
      );
    }

    return url.origin;
  }

  function getOrigin() {
    const configuredOrigin =
      getEnv("CARDLEO_SITE_URL") ||
      getEnv("APP_BASE_URL") ||
      DEFAULT_SITE_URL;

    return parseConfiguredOrigin(
      configuredOrigin
    );
  }

  function getAllowedOrigins() {
    const origins = new Set([
      "https://cardleorewards.com",
      "https://www.cardleorewards.com",
    ]);

    const siteUrl =
      getEnv("CARDLEO_SITE_URL");

    const appUrl =
      getEnv("APP_BASE_URL");

    if (siteUrl) {
      origins.add(
        parseConfiguredOrigin(siteUrl)
      );
    }

    if (appUrl) {
      origins.add(
        parseConfiguredOrigin(appUrl)
      );
    }

    return origins;
  }

  /* ============================================================
     REQUEST ORIGIN VALIDATION
  ============================================================ */

  function validateRequestOrigin(req) {
    const origin =
      getHeader(req, "origin");

    const fetchSite =
      getHeader(req, "sec-fetch-site");

    if (
      origin &&
      !getAllowedOrigins().has(origin)
    ) {
      return {
        valid: false,
        code: "ORIGIN_NOT_ALLOWED",
        message:
          "Open Card Leo Travel from your member portal.",
      };
    }

    if (
      !origin &&
      fetchSite &&
      !["same-origin", "none"].includes(fetchSite)
    ) {
      return {
        valid: false,
        code: "CROSS_SITE_REQUEST_BLOCKED",
        message:
          "Open Card Leo Travel from your member portal.",
      };
    }

    return {
      valid: true,
    };
  }

  /* ============================================================
     AUTHENTICATED MEMBER LOOKUP
  ============================================================ */

  async function loadAuthenticatedMember(req) {
    const origin = getOrigin();

    let response;

    try {
      response = await fetchImpl(
        `${origin}/api/auth/me`,
        {
          method: "GET",

          headers: {
            cookie: getHeader(req, "cookie"),

            ...(getHeader(req, "authorization")
              ? {
                  authorization: getHeader(
                    req,
                    "authorization"
                  ),
                }
              : {}),

            accept: "application/json",
          },

          cache: "no-store",

          redirect: "error",

          signal: AbortSignal.timeout(
            MEMBER_LOOKUP_TIMEOUT_MS
          ),
        }
      );
    } catch {
      return {
        error: "MEMBER_LOOKUP_FAILED",
        status: 502,
        message:
          "Unable to verify your Card Leo membership right now.",
      };
    }

    if (response.status === 401) {
      return {
        error: "AUTH_REQUIRED",
        status: 401,
        message:
          "Please sign in before opening Card Leo Travel.",
      };
    }

    if (response.status === 403) {
      return {
        error: "MEMBERSHIP_NOT_ACTIVE",
        status: 403,
        message:
          "Your membership does not currently have access to Card Leo Travel.",
      };
    }

    if (!response.ok) {
      return {
        error: "MEMBER_LOOKUP_FAILED",
        status: 502,
        message:
          "Unable to verify your Card Leo membership right now.",
      };
    }

    let payload;

    try {
      payload = await response.json();
    } catch {
      return {
        error:
          "MEMBER_LOOKUP_INVALID_RESPONSE",
        status: 502,
        message:
          "Card Leo could not read your membership information.",
      };
    }

    const data = unwrapResponse(payload);

    if (!isObject(data)) {
      return {
        error:
          "MEMBER_LOOKUP_INVALID_RESPONSE",
        status: 502,
        message:
          "Card Leo could not read your membership information.",
      };
    }

    if (
      payload?.authenticated === false ||
      data.authenticated === false
    ) {
      return {
        error: "AUTH_REQUIRED",
        status: 401,
        message:
          "Please sign in before opening Card Leo Travel.",
      };
    }

    if (
      payload?.success === false ||
      payload?.ok === false ||
      data.success === false ||
      data.ok === false
    ) {
      return {
        error: "MEMBER_LOOKUP_FAILED",
        status: 502,
        message:
          "Unable to verify your Card Leo membership right now.",
      };
    }

    if (
      data.authenticated !== true &&
      payload?.authenticated !== true
    ) {
      return {
        error:
          "MEMBER_LOOKUP_INVALID_RESPONSE",
        status: 502,
        message:
          "Card Leo could not confirm your authenticated membership.",
      };
    }

    return {
      data,
    };
  }

  /* ============================================================
     RESOLVE AUTHENTICATED MEMBER
  ============================================================ */

  function resolveMember(data) {
    const candidates = [
      data?.member,
      data?.profile,
      data?.user,
      data?.data?.member,
      data?.data?.profile,
      data?.data?.user,
    ];

    for (const candidate of candidates) {
      if (isObject(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  /* ============================================================
     VERIFY MEMBERSHIP ENTITLEMENTS
  ============================================================ */

  function getVerifiedEntitlements(
    member,
    data = {}
  ) {
    const top = data.entitlements;

    const nested = member?.entitlements;

    const entitlements = isObject(top)
      ? top
      : nested;

    const boolFields = [
      "membershipActive",
      "isLifetimeFounder",
      "canAccessPortal",
      "canUseBenefits",
      "requiresMonthlyPayment",
    ];

    if (
      !isObject(entitlements) ||
      !["regular", "founder"].includes(
        entitlements.membershipType
      ) ||
      boolFields.some(
        (field) =>
          typeof entitlements[field] !== "boolean"
      )
    ) {
      throw createError(
        "Card Leo could not verify your membership permissions. Please try again.",
        "MEMBER_ENTITLEMENTS_UNAVAILABLE",
        503
      );
    }

    if (
      isObject(top) &&
      isObject(nested) &&
      ["membershipType", ...boolFields].some(
        (field) =>
          top[field] !== nested[field]
      )
    ) {
      throw createError(
        "Your membership information changed. Please try again.",
        "MEMBER_ENTITLEMENTS_INCONSISTENT",
        503
      );
    }

    return entitlements;
  }

  /* ============================================================
     REGULAR AND FOUNDER MEMBERSHIP ELIGIBILITY
  ============================================================ */

  function isEligibleMember(
    member,
    data = {}
  ) {
    if (!isObject(member)) {
      return false;
    }

    const entitlement =
      getVerifiedEntitlements(
        member,
        data
      );

    if (
      !entitlement.canAccessPortal ||
      !entitlement.membershipActive ||
      !entitlement.canUseBenefits
    ) {
      return false;
    }

    /*
     * Lifetime Founders do not require
     * a recurring monthly subscription.
     */

    if (
      entitlement.membershipType === "founder"
    ) {
      return (
        entitlement.isLifetimeFounder &&
        entitlement.requiresMonthlyPayment === false
      );
    }

    /*
     * Regular members must satisfy
     * the recurring membership requirements.
     */

    if (
      entitlement.isLifetimeFounder ||
      !entitlement.requiresMonthlyPayment
    ) {
      return false;
    }

    const membershipStatus =
      normalizeStatus(
        member.membership_status ||
        member.membershipStatus
      );

    const subscriptionStatus =
      normalizeStatus(
        member.subscription_status ||
        member.subscriptionStatus
      );

    const paymentStatus =
      normalizeStatus(
        member.payment_status ||
        member.paymentStatus
      );

    const accountStatus =
      normalizeStatus(
        member.status ||
        member.account_status ||
        member.accountStatus
      );

    const approvalStatus =
      normalizeStatus(
        member.approval_status ||
        member.approvalStatus
      );

    const statuses = [
      membershipStatus,
      subscriptionStatus,
      paymentStatus,
      accountStatus,
      approvalStatus,
    ].filter(Boolean);

    if (
      statuses.some(
        (status) =>
          BLOCKED_STATUSES.has(status)
      )
    ) {
      return false;
    }

    if (
      paymentStatus &&
      !PAID_STATUSES.has(paymentStatus)
    ) {
      return false;
    }

    return statuses.some(
      (status) =>
        ACTIVE_STATUSES.has(status)
    );
  }

  /* ============================================================
     EXISTING ACCESS MEMBER IDENTIFIER
  ============================================================ */

  function getAccessMemberKey(
    member,
    data = {}
  ) {
    const access = isObject(data.access)
      ? data.access
      : isObject(data.accessPerks)
        ? data.accessPerks
        : {};

    const candidates = [
      member.access_member_identifier,
      member.accessMemberIdentifier,
      member.member_customer_identifier,
      member.memberCustomerIdentifier,
      member.access_member_key,
      member.accessMemberKey,
      member.access_member_id,

      access.member_identifier,
      access.memberIdentifier,
      access.member_customer_identifier,
      access.memberCustomerIdentifier,
      access.access_member_identifier,
    ];

    for (const value of candidates) {
      if (
        typeof value === "string" &&
        value.trim()
      ) {
        return value.trim();
      }
    }

    return null;
  }

  /* ============================================================
     INDEPENDENT TRAVEL ENVIRONMENT
  ============================================================ */

  function getTravelEnvironment() {
    /*
     * Travel has its own environment variable.
     *
     * Priority:
     *
     * 1. ACCESS_TRAVEL_ENVIRONMENT
     * 2. ACCESS_ENVIRONMENT
     * 3. Default stage environment
     *
     * ACCESS_OFFERS_ENVIRONMENT is intentionally
     * independent of Travel configuration.
     */

    const value = getEnv(
      "ACCESS_TRAVEL_ENVIRONMENT",
      getEnv(
        "ACCESS_ENVIRONMENT",
        DEFAULT_ACCESS_ENVIRONMENT
      )
    ).toLowerCase();

    if (
      [
        "stage",
        "staging",
        "test",
        "sandbox",
      ].includes(value)
    ) {
      return "stage";
    }

    if (
      [
        "production",
        "prod",
        "live",
      ].includes(value)
    ) {
      return "production";
    }

    throw createError(
      "Card Leo Travel environment must be stage or production.",
      "TRAVEL_ENVIRONMENT_INVALID",
      503
    );
  }

  /* ============================================================
     TRAVEL AUTHENTICATION CONFIGURATION
  ============================================================ */

  function getTravelConfiguration() {
    const environment =
      getTravelEnvironment();

    const defaultAuthUrl =
      environment === "production"
        ? DEFAULT_PRODUCTION_TRAVEL_AUTH_URL
        : DEFAULT_STAGE_TRAVEL_AUTH_URL;

    const expectedHostname =
      new URL(defaultAuthUrl).hostname;

    const apiKey = getEnv(
      "ACCESS_TRAVEL_API_KEY"
    );

    if (!apiKey) {
      throw createError(
        "Card Leo Travel is not configured yet.",
        "TRAVEL_NOT_CONFIGURED",
        503
      );
    }

    const configuredUrl =
      getEnv("ACCESS_TRAVEL_AUTH_URL") ||
      defaultAuthUrl;

    let url;

    try {
      url = new URL(configuredUrl);
    } catch {
      throw createError(
        "Card Leo Travel authentication URL is invalid.",
        "TRAVEL_AUTH_URL_INVALID",
        503
      );
    }

    /*
     * Only allow the approved Access Travel
     * authentication endpoint for the selected
     * Travel environment.
     *
     * Never send the API key to an arbitrary URL.
     */

    if (
      url.protocol !== "https:" ||
      url.hostname !== expectedHostname ||
      url.pathname !== "/api/v1/tokens" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    ) {
      throw createError(
        "Card Leo Travel authentication URL must match the configured Travel environment.",
        "TRAVEL_AUTH_URL_INVALID",
        503
      );
    }

    return {
      apiKey,
      authUrl: url.toString(),
    };
  }

  /* ============================================================
     BUILD TRAVEL SESSION PAYLOAD
  ============================================================ */

  function buildTravelPayload(
    member,
    memberKey
  ) {
    const payload = {
      member_key: memberKey,
      scope: "travel",
    };

    const email = normalizeString(
      member.email ||
      member.email_address ||
      member.emailAddress
    );

    let firstName = normalizeString(
      member.first_name ||
      member.firstName
    );

    let lastName = normalizeString(
      member.last_name ||
      member.lastName
    );

    const fullName = normalizeString(
      member.full_name ||
      member.fullName ||
      member.name
    );

    if (
      (!firstName || !lastName) &&
      fullName
    ) {
      const parts = fullName
        .split(/\s+/)
        .filter(Boolean);

      firstName ||= parts[0] || "";

      lastName ||= parts
        .slice(1)
        .join(" ");
    }

    if (email) {
      payload.email = email;
    }

    if (firstName) {
      payload.first_name = firstName;
    }

    if (lastName) {
      payload.last_name = lastName;
    }

    return payload;
  }

  /* ============================================================
     REQUEST ACCESS TRAVEL SESSION
  ============================================================ */

  async function requestTravelSession({
    member,
    memberKey,
    configuration,
  }) {
    const payload = buildTravelPayload(
      member,
      memberKey
    );

    let response;

    try {
      response = await fetchImpl(
        configuration.authUrl,
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization:
              `Bearer ${configuration.apiKey}`,
          },

          body: JSON.stringify(payload),

          cache: "no-store",

          redirect: "error",

          signal: AbortSignal.timeout(
            TRAVEL_AUTH_TIMEOUT_MS
          ),
        }
      );
    } catch {
      throw createError(
        "Unable to connect to Access Travel right now.",
        "ACCESS_TRAVEL_CONNECTION_FAILED",
        502
      );
    }

    /* ==========================================================
       HANDLE ACCESS TRAVEL ERRORS
    ========================================================== */

    if (!response.ok) {
      console.error(
        "Access Travel authentication failed",
        {
          status: response.status,
        }
      );

      if (response.status === 429) {
        throw createError(
          "Access Travel is busy. Please try again shortly.",
          "ACCESS_TRAVEL_RATE_LIMITED",
          429
        );
      }

      throw createError(
        "Access Travel could not create your session.",
        "ACCESS_TRAVEL_AUTH_FAILED",
        502
      );
    }

    /* ==========================================================
       READ ACCESS TRAVEL RESPONSE
    ========================================================== */

    let data;

    try {
      data = await response.json();
    } catch {
      throw createError(
        "Access Travel returned an unreadable response.",
        "INVALID_ACCESS_TRAVEL_RESPONSE",
        502
      );
    }

    /* ==========================================================
       VALIDATE TEMPORARY SESSION TOKEN
    ========================================================== */

    if (
      data?.success === false ||
      data?.ok === false ||
      typeof data?.session_token !== "string" ||
      !data.session_token.trim() ||
      data.session_token.trim() === configuration.apiKey
    ) {
      throw createError(
        "Access Travel did not return a session token.",
        "INVALID_ACCESS_TRAVEL_RESPONSE",
        502
      );
    }

    return {
      sessionToken: data.session_token,
    };
  }

  /* ============================================================
     MAIN API HANDLER
  ============================================================ */

  async function handler(req, res) {
    setPrivateHeaders(res);

    /* ==========================================================
       REQUIRE POST REQUEST
    ========================================================== */

    if (req.method !== "POST") {
      res.setHeader(
        "Allow",
        "POST"
      );

      return sendFailure(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Method not allowed. Use POST."
      );
    }

    try {

      /* ========================================================
         VALIDATE REQUEST ORIGIN
      ======================================================== */

      const originCheck =
        validateRequestOrigin(req);

      if (!originCheck.valid) {
        return sendFailure(
          res,
          403,
          originCheck.code,
          originCheck.message
        );
      }

      /* ========================================================
         VERIFY AUTHENTICATED CARD LEO MEMBER
      ======================================================== */

      const auth =
        await loadAuthenticatedMember(req);

      if (auth.error) {
        return sendFailure(
          res,
          auth.status,
          auth.error,
          auth.message
        );
      }

      /* ========================================================
         RESOLVE MEMBER ACCOUNT
      ======================================================== */

      const member = resolveMember(
        auth.data
      );

      if (!member) {
        return sendFailure(
          res,
          401,
          "MEMBER_NOT_FOUND",
          "Please sign in again to open Card Leo Travel."
        );
      }

      /* ========================================================
         VERIFY MEMBERSHIP ACCESS
      ======================================================== */

      if (
        !isEligibleMember(
          member,
          auth.data
        )
      ) {
        return sendFailure(
          res,
          403,
          "MEMBERSHIP_NOT_ACTIVE",
          "Your Card Leo membership must be active and current before Travel can be opened."
        );
      }

      /* ========================================================
         VERIFY EXISTING ACCESS MEMBER KEY
      ======================================================== */

      const memberKey =
        getAccessMemberKey(
          member,
          auth.data
        );

      if (!memberKey) {
        return sendFailure(
          res,
          409,
          "ACCESS_MEMBER_KEY_MISSING",
          "Your Card Leo account is missing its permanent Access member identifier. Please contact Card Leo support to connect your Travel access."
        );
      }

      /* ========================================================
         LOAD INDEPENDENT TRAVEL CONFIGURATION
      ======================================================== */

      const configuration =
        getTravelConfiguration();

      /* ========================================================
         CREATE TEMPORARY TRAVEL SESSION
      ======================================================== */

      const result =
        await requestTravelSession({
          member,
          memberKey,
          configuration,
        });

      /* ========================================================
         RETURN TEMPORARY SESSION TO TRAVEL SDK
      ======================================================== */

      return sendJson(
        res,
        200,
        {
          ok: true,
          success: true,
          session_token:
            result.sessionToken,
        }
      );

    } catch (error) {

      /* ========================================================
         SAFE ERROR HANDLING
      ======================================================== */

      const status =
        Number.isInteger(error?.status) &&
        error.status >= 400 &&
        error.status <= 599
          ? error.status
          : 500;

      const code =
        normalizeString(error?.code) ||
        "TRAVEL_SESSION_ERROR";

      /*
       * Never log API keys, session tokens,
       * member identifiers or personal information.
       */

      console.error(
        "Card Leo Travel session error",
        {
          code,
          status,
        }
      );

      return sendFailure(
        res,
        status,
        code,
        status === 500
          ? "Unable to open Card Leo Travel right now."
          : error.message
      );
    }
  }

  return handler;
}

/* ==============================================================
   VERCEL DEFAULT EXPORT
============================================================== */

export default createTravelSessionHandler();