// api/access/sso.js
//
// Card Leo Rewards — Access Perks SSO
//
// GET:
// - Authenticate the Card Leo member.
// - Verify membership eligibility.
// - Require confirmed Access enrollment.
// - Redirect to the configured Access SSO URL.
//
// Enrollment controls:
// - Preview synchronization using GET.
// - Explicitly request OPEN using POST when eligible.
// - Never bypass provider confirmation.
// - Never automatically repeat an unresolved import.
//
// Server-side only.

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

  const key = normalizeString(
    member?.access_member_key
  );

  if (saved && customer && saved !== customer) {
    return "";
  }

  const identifier = saved || customer;

  if (key && identifier && key !== identifier) {
    return "";
  }

  return identifier;
}

function validCustomerIdentifier(value) {
  const identifier = normalizeString(value);

  return Boolean(identifier) &&
    identifier.length <= 256 &&
    ![".", ".."].includes(identifier) &&
    !/[\s\x00-\x1f\x7f]/.test(identifier);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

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

/* ============================================================
   ENROLLMENT CONTROLS
============================================================ */

function enrollmentControls() {
  const checkButton = document.getElementById("checkAccess");
  const activateButton = document.getElementById("activateAccess");
  const feedback = document.getElementById("accessFeedback");

  if (!checkButton || !activateButton || !feedback) {
    return;
  }

  let busy = false;
  let canActivate = false;

  function setBusy(value) {
    busy = value;
    checkButton.disabled = value;
    activateButton.disabled = value || !canActivate;
  }

  function showMessage(message) {
    feedback.textContent = message;
  }

  async function readResponse(response) {
    const contentType =
      response.headers.get("content-type") || "";

    if (!contentType.includes("application/json")) {
      throw new Error("Unexpected server response.");
    }

    return response.json();
  }

  async function checkEnrollment() {
    if (busy) return;

    canActivate = false;
    activateButton.hidden = true;

    setBusy(true);
    showMessage("Checking enrollment status…");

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
        showMessage("Your session expired. Please sign in again.");
        return;
      }

      const data = await readResponse(response);

      if (!response.ok) {
        showMessage(
          data.message || "Unable to verify enrollment."
        );
        return;
      }

      if (data.desired_access_status !== "OPEN") {
        showMessage(
          "Your membership is not currently eligible for Access Perks. " +
          "Contact Card Leo support if you believe this is incorrect."
        );
        return;
      }

      const status = String(
        data.access?.member_status || ""
      ).toUpperCase();

      if (
        data.access?.perks_ready === true &&
        status === "OPEN"
      ) {
        showMessage("Opening Access Perks…");

        window.location.replace("/api/access/sso");
        return;
      }

      if (
        data.access?.reconciliation_required === true ||
        status === "SYNC_PENDING"
      ) {
        showMessage(
          "A previous Access request is awaiting confirmation. " +
          "Contact Card Leo support before submitting another request."
        );
        return;
      }

      if (
        data.configuration?.valid !== true ||
        data.configuration?.enabled !== true
      ) {
        showMessage(
          "Access enrollment is currently unavailable. " +
          "Please contact Card Leo support."
        );
        return;
      }

      // A fresh, eligible account can explicitly request OPEN.
      // The server independently checks eligibility and sync locks.
      canActivate = true;
      activateButton.hidden = false;

      showMessage(
        "Your Card Leo membership is eligible. " +
        "Select Activate Access Perks to request enrollment."
      );

    } catch {
      showMessage(
        "Unable to check enrollment. Please try again later."
      );
    } finally {
      setBusy(false);
    }
  }

  async function activateEnrollment() {
    if (busy || !canActivate) return;

    canActivate = false;
    activateButton.hidden = true;

    setBusy(true);
    showMessage("Requesting Access Perks enrollment…");

    try {
      const response = await fetch(
        "/api/access/sync-member",
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",

          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },

          body: JSON.stringify({
            action: "open",
          }),
        }
      );

      if (response.status === 401) {
        showMessage("Your session expired. Please sign in again.");
        return;
      }

      const data = await readResponse(response);

      const complete = response.ok && (
        data.code === "ACCESS_SYNC_COMPLETE" ||
        data.code === "ACCESS_ALREADY_SYNCED"
      );

      if (complete) {
        showMessage("Checking Access confirmation…");

        // The SSO route independently checks the saved record.
        window.location.replace("/api/access/sso");
        return;
      }

      if (
        response.status === 202 ||
        data.code === "ACCESS_AMT_IMPORT_PENDING" ||
        data.code === "ACCESS_SYNC_PENDING_REVIEW" ||
        data.code === "ACCESS_SYNC_REVIEW_REQUIRED"
      ) {
        showMessage(
          "Access confirmation is pending. " +
          "Contact Card Leo support before submitting another request."
        );
        return;
      }

      showMessage(
        data.message ||
        "Enrollment could not be completed. Contact Card Leo support."
      );

    } catch {
      showMessage(
        "The enrollment result could not be verified. " +
        "Contact support before retrying."
      );
    } finally {
      setBusy(false);
    }
  }

  checkButton.addEventListener("click", checkEnrollment);

  activateButton.addEventListener(
    "click",
    activateEnrollment
  );
}

/* ============================================================
   ERROR PAGE
============================================================ */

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

  const target =
    status === 401 ? LOGIN_URL : BENEFITS_URL;

  const showControls =
    code === "ACCESS_MEMBER_NOT_OPEN" ||
    code === "ACCESS_PERKS_NOT_READY" ||
    code === "ACCESS_MEMBER_SUSPENDED";

  const controls = showControls
    ? `
      <div class="controls">
        <button id="checkAccess" type="button">
          Check enrollment status
        </button>

        <button
          id="activateAccess"
          type="button"
          hidden
          disabled
        >
          Activate Access Perks
        </button>
      </div>

      <p
        id="accessFeedback"
        role="status"
        aria-live="polite"
      ></p>

      <script>
        (${enrollmentControls.toString()})();
      </script>
    `
    : "";

  return res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta
    name="viewport"
    content="width=device-width, initial-scale=1"
  >
  <meta name="robots" content="noindex,nofollow">
  <title>Access Perks | Card Leo</title>

  <style>
    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: #080808;
      color: #f8f3e7;
      font-family: system-ui, Arial, sans-serif;
    }

    main {
      width: min(800px, 100%);
      padding: clamp(24px, 5vw, 40px);
      border: 1px solid #594b2e;
      border-radius: 28px;
      background: #101010;
    }

    h1 {
      color: #f7d98b;
      margin: 0 0 24px;
      font-size: clamp(30px, 5vw, 40px);
    }

    p {
      line-height: 1.7;
    }

    button,
    a {
      display: inline-block;
      border: 0;
      border-radius: 999px;
      background: #edc66a;
      color: #080808;
      padding: 15px 26px;
      font: inherit;
      font-weight: 800;
      text-decoration: none;
      cursor: pointer;
    }

    button[hidden] {
      display: none;
    }

    button:disabled {
      opacity: .6;
      cursor: wait;
    }

    button:focus-visible,
    a:focus-visible {
      outline: 3px solid #fff;
      outline-offset: 4px;
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin: 22px 0;
    }

    .reference {
      color: #aaa;
      font-size: 13px;
    }

    #accessFeedback {
      color: #f7d98b;
    }
  </style>
</head>

<body>
  <main>
    <h1>Access Perks</h1>

    <p>${escapeHtml(message)}</p>

    <p class="reference">
      Reference: ${escapeHtml(code)}
    </p>

    ${controls}

    <a href="${target}">
      ${status === 401 ? "Sign in" : "Back to benefits"}
    </a>
  </main>
</body>
</html>`);
}

/* ============================================================
   SSO CONFIGURATION
============================================================ */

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

  const ssoUrl = getAccessDealsSsoUrl();

  let validUrl = false;

  try {
    const url = new URL(ssoUrl);

    validUrl =
      url.protocol === "https:" &&
      !url.username &&
      !url.password;

  } catch {
    validUrl = false;
  }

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

/* ============================================================
   EXISTING ACCESS CVT FORMAT
============================================================ */

// Preserve the existing format pending confirmation from Access.
// Access must confirm the required SSO signing contract.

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
    throw new Error("Missing Access SSO identifier.");
  }

  return parts.join("-");
}

function generateAccessCvt(options) {
  return crypto
    .createHash("sha256")
    .update(buildCvtSource(options), "utf8")
    .digest("hex");
}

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
    throw new Error("Invalid Access SSO URL.");
  }

  url.searchParams.set("cvt", cvt);

  if (url.toString().length > MAX_REDIRECT_URL_LENGTH) {
    throw new Error("Access SSO URL is too long.");
  }

  return url.toString();
}

/* ============================================================
   SSO HANDLER
============================================================ */

export function createAccessSsoHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  getConfiguration = validateSsoConfiguration,
} = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Cookie, Authorization");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendError(
        req, res, 405,
        "METHOD_NOT_ALLOWED",
        "Use GET to open Access Perks."
      );
    }

    try {
      /* ======================================================
         AUTHENTICATE CARD LEO MEMBER
      ====================================================== */

      const context = await authenticate(req);

      const identity = context?.member;
      const e = context?.entitlements;

      if (
        !identity?.id ||
        !e ||
        !["regular", "founder"].includes(e.membershipType) ||
        [
          "canAccessPortal",
          "canUseBenefits",
          "membershipActive",
          "isLifetimeFounder",
        ].some(key => typeof e[key] !== "boolean")
      ) {
        return sendError(
          req, res, 503,
          "MEMBER_ACCESS_UNAVAILABLE",
          "Unable to verify your membership."
        );
      }

      /* ======================================================
         VERIFY MEMBERSHIP ELIGIBILITY
      ====================================================== */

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
          req, res, 403,
          "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
          "Your Card Leo membership must be active before opening Access Perks."
        );
      }

      /* ======================================================
         LOAD CURRENT MEMBER RECORD
      ====================================================== */

      const client = await getClient();

      const { data: member, error } = await client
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
          req, res, 503,
          "MEMBER_ACCESS_UNAVAILABLE",
          "Unable to retrieve your Access membership."
        );
      }

      /* ======================================================
         VERIFY SNAPSHOT
      ====================================================== */

      const snapshotChanged = SNAPSHOT_FIELDS.some(
        key => {
          const actual = normalizeString(member[key]);
          const expected = normalizeString(identity[key]);

          // Identifiers are case-sensitive.
          if (
            key === "access_member_identifier" ||
            key === "member_customer_identifier"
          ) {
            return actual !== expected;
          }

          return actual.toLowerCase() !==
            expected.toLowerCase();
        }
      );

      if (snapshotChanged) {
        return sendError(
          req, res, 503,
          "MEMBER_SNAPSHOT_CHANGED",
          "Your membership changed. Please try again."
        );
      }

      /* ======================================================
         VERIFY ACCESS STATUS
      ====================================================== */

      const status = normalizeString(
        member.access_member_status
      ).toUpperCase();

      const accountStatus = normalizeString(
        member.account_status
      ).toUpperCase();

      // Card Leo account blocks must always be enforced.
      if (BLOCKED.has(accountStatus)) {
        return sendError(
          req, res, 403,
          "ACCESS_MEMBER_SUSPENDED",
          "Your Card Leo account is restricted. Contact Card Leo support."
        );
      }

      /*
       * A previously suspended Access record may belong to
       * a currently eligible Card Leo member.
       *
       * The enrollment controls can request an authorized
       * OPEN through the synchronization endpoint.
       * No local status is changed here.
       */
      if (
        status !== normalizeString(OPEN_STATUS).toUpperCase() ||
        member.access_perks_ready !== true ||
        normalizeString(member.access_sync_error)
      ) {
        return sendError(
          req, res, 403,
          "ACCESS_MEMBER_NOT_OPEN",
          "Your Access Perks enrollment needs confirmation. Check enrollment status to continue.",
          {
            accessMemberStatus: status || "NOT_SYNCED",
          }
        );
      }

      /* ======================================================
         VALIDATE PERMANENT MEMBER IDENTITY
      ====================================================== */

      const memberKey = getCustomerIdentifier(member);

      if (!validCustomerIdentifier(memberKey)) {
        return sendError(
          req, res, 403,
          "ACCESS_MEMBER_IDENTIFIER_MISSING",
          "Your Access member identifier is missing or inconsistent. Contact Card Leo support."
        );
      }

      /* ======================================================
         VALIDATE SSO CONFIGURATION
      ====================================================== */

      const config = await getConfiguration();

      if (!config?.valid) {
        return sendError(
          req, res, 503,
          "ACCESS_SSO_NOT_CONFIGURED",
          "Card Leo Access Perks SSO is not fully configured."
        );
      }

      /* ======================================================
         GENERATE EXISTING ACCESS CVT
      ====================================================== */

      const cvt = generateAccessCvt({
        organizationKey: config.organizationKey,
        programKey: config.programKey,
        memberKey,
      });

      const launchUrl = buildAccessLaunchUrl({
        ssoUrl: config.ssoUrl,
        cvt,
      });

      /* ======================================================
         JSON RESPONSE
      ====================================================== */

      if (wantsJsonResponse(req)) {
        return sendJson(res, 200, {
          success: true,
          ok: true,
          authenticated: true,
          ready: true,

          provider: "access-development",
          product: "access-perks",

          access: {
            memberIdentifier: memberKey,
            status,
            perksReady: true,
          },

          launchUrl,
          redirect: launchUrl,
        });
      }

      /* ======================================================
         REDIRECT TO ACCESS PERKS
      ====================================================== */

      res.statusCode = 302;
      res.setHeader("Location", launchUrl);

      return res.end();

    } catch (error) {
      if (error?.status === 401) {
        return sendError(
          req, res, 401,
          "MEMBER_LOGIN_REQUIRED",
          "Please sign in before opening Access Perks."
        );
      }

      if (error?.status === 403) {
        return sendError(
          req, res, 403,
          "ACCESS_SYNC_FORBIDDEN",
          "Your account is not authorized to open Access Perks."
        );
      }

      console.error("ACCESS_SSO_FAILED", {
        code: "ACCESS_SSO_FAILED",
      });

      return sendError(
        req, res, 503,
        "ACCESS_SSO_FAILED",
        "Card Leo could not open Access Perks right now."
      );
    }
  };
}

export default createAccessSsoHandler();

export {
  normalizeAccessSsoKey,
  buildCvtSource,
  generateAccessCvt,
  buildAccessLaunchUrl,
  getAccessDealsSsoUrl,
  validateSsoConfiguration,
};