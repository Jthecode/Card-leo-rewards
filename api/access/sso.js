// api/access/sso.js

import crypto from "node:crypto";

import {
  getOrganizationCustomerIdentifier,
  getProgramCustomerIdentifier,
  OPEN_STATUS,
} from "../../lib/access-amt.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

const BENEFITS_URL = "/portal/benefits.html";
const LOGIN_URL = "/login.html";

const MAX_REDIRECT_URL_LENGTH = 2048;

const BLOCKED = new Set([
  "SUSPEND",
  "SUSPENDED",
  "CLOSED",
  "INACTIVE",
  "DISABLED",
  "BLOCKED",
  "BANNED",
  "DENIED",
  "REJECTED",
  "CANCELED",
  "CANCELLED",
]);

const SNAPSHOT_FIELDS = [
  "status",
  "payment_status",
  "membership_status",
  "approval_status",
  "account_status",
  "access_member_status",
  "access_perks_ready",
  "access_member_identifier",
  "member_customer_identifier",
];

// ============================================================
// UTILITIES
// ============================================================

function normalizeString(value) {
  return typeof value === "string" ||
    typeof value === "number"
    ? String(value).trim()
    : "";
}

function getEnv(name) {
  return normalizeString(process.env[name]);
}

function getCustomerIdentifier(member) {
  const saved = normalizeString(
    member?.access_member_identifier
  );

  const customer = normalizeString(
    member?.member_customer_identifier
  );

  if (saved && customer && saved !== customer) {
    return "";
  }

  return saved || customer;
}

function validCustomerIdentifier(value) {
  const id = normalizeString(value);

  return Boolean(id) &&
    id.length <= 256 &&
    ![".", ".."].includes(id) &&
    !/[\s\x00-\x1f\x7f]/.test(id);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// ============================================================
// RESPONSE FORMAT
// ============================================================

function wantsJsonResponse(req) {
  const accept = normalizeString(
    req.headers?.accept
  ).toLowerCase();

  return normalizeString(
    req.query?.format
  ).toLowerCase() === "json" ||
    (
      accept.includes("application/json") &&
      !accept.includes("text/html")
    );
}

function sendJson(res, status, payload) {
  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  return res.end(JSON.stringify(payload));
}

// ============================================================
// ENROLLMENT STATUS CHECK
// ============================================================

function enrollmentControls() {
  const button =
    document.getElementById("checkAccess");

  const feedback =
    document.getElementById("accessFeedback");

  button.addEventListener("click", async () => {
    button.disabled = true;

    feedback.textContent =
      "Checking enrollment status…";

    try {
      const response = await fetch(
        "/api/access/sync-member",
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",

          headers: {
            Accept: "application/json",
          },
        }
      );

      if (response.status === 401) {
        feedback.textContent =
          "Your session expired. Please sign in again.";

        return;
      }

      const data = await response.json();

      if (
        !response.ok ||
        data.desired_access_status !== "OPEN"
      ) {
        feedback.textContent =
          data.message ||
          "Membership could not be verified.";

        return;
      }

      const status = String(
        data.access?.member_status || ""
      ).toUpperCase();

      if (
        data.access?.perks_ready === true &&
        status === "OPEN"
      ) {
        window.location.replace(
          "/api/access/sso"
        );

        return;
      }

      // Avoid duplicate AMT imports while an existing
      // enrollment is awaiting provider confirmation.

      if (
        [
          "SYNC_PENDING",
          "PENDING",
          "SUSPEND",
          "SUSPENDED",
          "CLOSED",
          "INACTIVE",
          "DISABLED",
          "OPEN",
        ].includes(status)
      ) {
        feedback.textContent =
          "Provider confirmation is still required. " +
          "Contact Card Leo support if this continues.";

        return;
      }

      feedback.textContent =
        "Enrollment is not confirmed. " +
        "Contact Card Leo support to reconcile the member record.";

    } catch {
      feedback.textContent =
        "Unable to check enrollment. Please try again later.";

    } finally {
      button.disabled = false;
    }
  });
}

// ============================================================
// ERROR PAGE
// ============================================================

function sendError(
  req,
  res,
  status,
  code,
  message,
  extra = {}
) {
  if (wantsJsonResponse(req)) {
    return sendJson(res, status, {
      success: false,
      ok: false,
      code,
      message,
      benefitsPage: BENEFITS_URL,
      ...extra,
    });
  }

  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "text/html; charset=utf-8"
  );

  const target = status === 401
    ? LOGIN_URL
    : BENEFITS_URL;

  const controls =
    code === "ACCESS_MEMBER_NOT_OPEN" ||
    code === "ACCESS_PERKS_NOT_READY";

  const button = controls
    ? '<p><button id="checkAccess" type="button">' +
      'Check enrollment status</button></p>' +

      '<p id="accessFeedback" role="status" ' +
      'aria-live="polite"></p>' +

      "<script>(" +
      enrollmentControls.toString() +
      ")();</script>"

    : "";

  return res.end(

    '<!doctype html>' +

    '<html lang="en">' +

    '<head>' +

    '<meta charset="utf-8">' +

    '<meta name="viewport" ' +
    'content="width=device-width, initial-scale=1">' +

    '<meta name="robots" content="noindex,nofollow">' +

    '<title>Access Perks | Card Leo</title>' +

    '<style>' +

    'body{' +
      'margin:0;' +
      'min-height:100vh;' +
      'display:grid;' +
      'place-items:center;' +
      'padding:24px;' +
      'box-sizing:border-box;' +
      'background:#080808;' +
      'color:#f8f3e7;' +
      'font-family:system-ui,Arial,sans-serif' +
    '}' +

    'main{' +
      'box-sizing:border-box;' +
      'width:min(640px,100%);' +
      'padding:32px;' +
      'border:1px solid #594b2e;' +
      'border-radius:24px;' +
      'background:#101010' +
    '}' +

    'h1{' +
      'color:#f7d98b;' +
      'margin-top:0' +
    '}' +

    'p{line-height:1.7}' +

    'button,a{' +
      'display:inline-block;' +
      'border:0;' +
      'border-radius:999px;' +
      'background:#edc66a;' +
      'color:#080808;' +
      'padding:13px 24px;' +
      'font:inherit;' +
      'font-weight:800;' +
      'text-decoration:none;' +
      'cursor:pointer' +
    '}' +

    'button:disabled{' +
      'opacity:.6;' +
      'cursor:wait' +
    '}' +

    '.reference{' +
      'color:#aaa;' +
      'font-size:13px' +
    '}' +

    '#accessFeedback{' +
      'color:#f7d98b' +
    '}' +

    '</style>' +

    '</head>' +

    '<body>' +

    '<main>' +

    '<h1>Access Perks</h1>' +

    '<p>' +
      escapeHtml(message) +
    '</p>' +

    '<p class="reference">Reference: ' +
      escapeHtml(code) +
    '</p>' +

    button +

    '<a href="' + target + '">' +

    (status === 401
      ? "Sign in"
      : "Back to benefits") +

    '</a>' +

    '</main>' +

    '</body>' +

    '</html>'
  );
}

// ============================================================
// ACCESS SSO CONFIGURATION
// ============================================================

function getAccessDealsSsoUrl() {
  return getEnv("ACCESS_DEALS_SSO_URL") ||
    getEnv("ACCESS_SSO_URL") ||
    getEnv("ACCESS_REMOTE_LOGIN_URL");
}

function validateSsoConfiguration() {
  const organizationKey =
    getOrganizationCustomerIdentifier();

  const programKey =
    getProgramCustomerIdentifier();

  const ssoUrl =
    getAccessDealsSsoUrl();

  let validUrl = false;

  try {
    const url = new URL(ssoUrl);

    validUrl =
      url.protocol === "https:" &&
      !url.username &&
      !url.password;

  } catch {}

  return {
    valid: Boolean(
      organizationKey &&
      programKey &&
      validUrl
    ),

    organizationKey,
    programKey,
    ssoUrl,
  };
}

// ============================================================
// EXISTING ACCESS CVT FORMAT
// ============================================================

function normalizeAccessSsoKey(value) {
  return normalizeString(value).toUpperCase();
}

function buildCvtSource({
  organizationKey,
  programKey,
  memberKey,
}) {
  const parts = [
    organizationKey,
    programKey,
    memberKey,
  ].map(normalizeAccessSsoKey);

  if (parts.some(part => !part)) {
    throw new Error(
      "Missing Access SSO identifier."
    );
  }

  return parts.join("-");
}

function generateAccessCvt(options) {
  return crypto
    .createHash("sha256")
    .update(
      buildCvtSource(options),
      "utf8"
    )
    .digest("hex");
}

// ============================================================
// ACCESS LAUNCH URL
// ============================================================

function buildAccessLaunchUrl({
  ssoUrl,
  cvt,
}) {
  const url = new URL(ssoUrl);

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "Invalid Access SSO URL."
    );
  }

  url.searchParams.set("cvt", cvt);

  if (
    url.toString().length >
    MAX_REDIRECT_URL_LENGTH
  ) {
    throw new Error(
      "Access SSO URL is too long."
    );
  }

  return url.toString();
}

// ============================================================
// ACCESS PERKS SSO HANDLER
// ============================================================

export function createAccessSsoHandler({
  authenticate =
    getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getConfiguration =
    validateSsoConfiguration,

} = {}) {

  return async function handler(req, res) {

    // ========================================================
    // PRIVATE RESPONSE HEADERS
    // ========================================================

    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    res.setHeader(
      "Referrer-Policy",
      "no-referrer"
    );

    res.setHeader(
      "X-Content-Type-Options",
      "nosniff"
    );

    // ========================================================
    // REQUEST METHOD
    // ========================================================

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendError(
        req,
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Use GET to open Access Perks."
      );
    }

    try {

      // ======================================================
      // AUTHENTICATE CARD LEO MEMBER
      // ======================================================

      const context =
        await authenticate(req);

      const identity =
        context?.member;

      const e =
        context?.entitlements;

      if (
        !identity?.id ||

        !e ||

        !["regular", "founder"].includes(
          e.membershipType
        ) ||

        [
          "canAccessPortal",
          "canUseBenefits",
          "membershipActive",
          "isLifetimeFounder",
        ].some(
          key =>
            typeof e[key] !== "boolean"
        )
      ) {
        return sendError(
          req,
          res,
          503,
          "MEMBER_ACCESS_UNAVAILABLE",
          "Unable to verify your membership."
        );
      }

      // ======================================================
      // VERIFY CARD LEO ELIGIBILITY
      // ======================================================

      if (
        !e.canAccessPortal ||

        !e.canUseBenefits ||

        !e.membershipActive ||

        (
          e.membershipType === "founder" &&
          !e.isLifetimeFounder
        )
      ) {
        return sendError(
          req,
          res,
          403,
          "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
          "Your Card Leo membership must be active before opening Access Perks."
        );
      }

      // ======================================================
      // LOAD CURRENT MEMBER RECORD
      // ======================================================

      const client =
        await getClient();

      const {
        data: member,
        error,
      } = await client
        .from("signups")
        .select("*")
        .eq("id", identity.id)
        .maybeSingle();

      if (
        error ||
        !member ||
        member.id !== identity.id
      ) {
        return sendError(
          req,
          res,
          503,
          "MEMBER_ACCESS_UNAVAILABLE",
          "Unable to retrieve your Access membership."
        );
      }

      // ======================================================
      // VERIFY MEMBERSHIP SNAPSHOT
      // ======================================================

      if (
        SNAPSHOT_FIELDS.some(
          key =>
            normalizeString(
              member[key]
            ).toLowerCase() !==

            normalizeString(
              identity[key]
            ).toLowerCase()
        )
      ) {
        return sendError(
          req,
          res,
          503,
          "MEMBER_SNAPSHOT_CHANGED",
          "Your membership changed. Please try again."
        );
      }

      // ======================================================
      // ACCESS MEMBER STATUS
      // ======================================================

      const status = normalizeString(
        member.access_member_status
      ).toUpperCase();

      // ======================================================
      // ENFORCE SUSPENSIONS
      // ======================================================

      if (
        BLOCKED.has(status) ||

        BLOCKED.has(
          normalizeString(
            member.account_status
          ).toUpperCase()
        )
      ) {
        return sendError(
          req,
          res,
          403,
          "ACCESS_MEMBER_SUSPENDED",
          "Your Access membership is suspended or inactive. Contact Card Leo support."
        );
      }

      // ======================================================
      // PERMANENT MEMBER IDENTIFIER
      // ======================================================

      const memberKey =
        getCustomerIdentifier(member);

      // ======================================================
      // CONFIRMED ENROLLMENT
      // ======================================================

      if (
        status !== normalizeString(
          OPEN_STATUS
        ).toUpperCase() ||

        member.access_perks_ready !== true
      ) {
        return sendError(
          req,
          res,
          403,
          "ACCESS_MEMBER_NOT_OPEN",

          "Access Perks enrollment is awaiting confirmation or reconciliation. Check status or contact support.",

          {
            accessMemberStatus:
              status || "NOT_SYNCED",
          }
        );
      }

      // ======================================================
      // VALIDATE MEMBER IDENTITY
      // ======================================================

      if (
        !validCustomerIdentifier(memberKey)
      ) {
        return sendError(
          req,
          res,
          403,
          "ACCESS_MEMBER_IDENTIFIER_MISSING",

          "Your Access member identifier is missing or inconsistent. Contact Card Leo support."
        );
      }

      // ======================================================
      // VALIDATE SSO CONFIGURATION
      // ======================================================

      const config =
        getConfiguration();

      if (!config.valid) {
        return sendError(
          req,
          res,
          503,
          "ACCESS_SSO_NOT_CONFIGURED",

          "Card Leo Access Perks SSO is not fully configured."
        );
      }

      // ======================================================
      // GENERATE ACCESS CVT
      // ======================================================

      const cvt = generateAccessCvt({
        organizationKey:
          config.organizationKey,

        programKey:
          config.programKey,

        memberKey,
      });

      // ======================================================
      // BUILD LAUNCH URL
      // ======================================================

      const launchUrl =
        buildAccessLaunchUrl({
          ssoUrl: config.ssoUrl,
          cvt,
        });

      // ======================================================
      // JSON RESPONSE
      // ======================================================

      if (
        wantsJsonResponse(req)
      ) {
        return sendJson(
          res,
          200,
          {
            success: true,
            ok: true,
            authenticated: true,
            ready: true,

            provider:
              "access-development",

            product:
              "access-perks",

            access: {
              memberIdentifier:
                memberKey,

              status,

              perksReady: true,
            },

            launchUrl,

            redirect:
              launchUrl,
          }
        );
      }

      // ======================================================
      // REDIRECT TO ACCESS PERKS
      // ======================================================

      res.statusCode = 302;

      res.setHeader(
        "Location",
        launchUrl
      );

      return res.end();

    } catch (error) {

      // ======================================================
      // EXPIRED CARD LEO SESSION
      // ======================================================

      if (
        error?.status === 401
      ) {
        return sendError(
          req,
          res,
          401,
          "MEMBER_LOGIN_REQUIRED",

          "Please sign in before opening Access Perks."
        );
      }

      // ======================================================
      // SERVER ERROR
      // ======================================================

      return sendError(
        req,
        res,
        503,
        "ACCESS_SSO_FAILED",

        "Card Leo could not open Access Perks right now."
      );
    }
  };
}

// ============================================================
// DEFAULT EXPORT
// ============================================================

export default createAccessSsoHandler();

// ============================================================
// HELPER EXPORTS
// ============================================================

export {
  normalizeAccessSsoKey,
  buildCvtSource,
  generateAccessCvt,
  buildAccessLaunchUrl,
  getAccessDealsSsoUrl,
  validateSsoConfiguration,
};