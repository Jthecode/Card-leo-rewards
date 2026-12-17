
// api/access/sso.js
// ============================================================
// CARD LEO REWARDS
// FILE 107 — ACCESS PERKS SSO AND ENROLLMENT RETRY
// ============================================================

import crypto from "node:crypto";

import {
  getOrganizationCustomerIdentifier,
  getProgramCustomerIdentifier,
  OPEN_STATUS,
} from "../../lib/access-amt.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  resolveAccessOffersMemberKey,
} from "../../lib/access-offers.js";

// ============================================================
// CONFIGURATION
// ============================================================

const DEFAULT_PORTAL_URL = "/portal/benefits.html";
const DEFAULT_LOGIN_URL = "/login.html";
const MAX_REDIRECT_URL_LENGTH = 2048;

// ============================================================
// UTILITIES
// ============================================================

function normalizeString(value) {
  return typeof value === "string" ||
    typeof value === "number"
    ? String(value).trim()
    : "";
}

function getEnv(name, fallback = "") {
  return normalizeString(process.env[name]) || fallback;
}

function getCustomerIdentifier(member) {
  return normalizeString(
    member?.access_member_identifier ||
    member?.member_customer_identifier
  );
}

function getProviderMemberKey(member) {
  return resolveAccessOffersMemberKey(member, {
    allowCustomerIdentifier: false,
  });
}

function validCustomerIdentifier(value) {
  const identifier = normalizeString(value);

  return Boolean(identifier) &&
    identifier.length <= 256 &&
    ![".", ".."].includes(identifier) &&
    !/[\s\x00-\x1f\x7f]/.test(identifier);
}

// ============================================================
// ACCESS ENROLLMENT DIAGNOSTICS
// ============================================================

function savedProviderStatus(member) {
  const error = normalizeString(
    member?.access_sync_error
  );

  const match = error.match(
    /\bHTTP\s+(401|403)\b/i
  );

  return match
    ? Number(match[1])
    : null;
}

function enrollmentNeedsReview(member, status) {
  return status === "SYNC_PENDING" ||

    [
      "ACCESS_SYNC_IN_PROGRESS",
      "ACCESS_AMT_IMPORT_PENDING",
      "ACCESS_SYNC_PENDING_REVIEW",
      "ACCESS_SYNC_REVIEW_REQUIRED",
      "ACCESS_MEMBER_KEY_MISMATCH",
      "ACCESS_MEMBER_KEY_STORAGE_REQUIRED",
    ].includes(
      normalizeString(
        member?.access_sync_error
      ).toUpperCase()
    );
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
// API RESPONSES
// ============================================================

function sendJson(res, status, payload) {
  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  return res.end(JSON.stringify(payload));
}

function wantsJsonResponse(req) {
  const format = normalizeString(
    req?.query?.format
  ).toLowerCase();

  if (format === "json") {
    return true;
  }

  const accept = normalizeString(
    req?.headers?.accept
  ).toLowerCase();

  return (
    accept.includes("application/json") &&
    !accept.includes("text/html")
  );
}

// ============================================================
// ENROLLMENT RETRY AND ERROR PAGE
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

      authenticated: status !== 401,

      message,

      code,

      benefitsPage: DEFAULT_PORTAL_URL,

      ...extra,
    });
  }

  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "text/html; charset=utf-8"
  );

  const target = status === 401
    ? DEFAULT_LOGIN_URL
    : DEFAULT_PORTAL_URL;

  const label = status === 401
    ? "Sign in"
    : "Back to benefits";

  // A failed enrollment may be retried by its authenticated member.

  const retryable =
    code === "ACCESS_MEMBER_NOT_OPEN" &&
    extra.retryAllowed === true;

  const retryMarkup = retryable
    ? `
      <p>
        <button
          id="retryAccess"
          type="button"
          class="button"
        >
          Retry Access enrollment
        </button>
      </p>

      <p
        id="retryStatus"
        role="status"
        aria-live="polite"
      ></p>

      <script>
        const button =
          document.getElementById("retryAccess");

        const feedback =
          document.getElementById("retryStatus");

        button.addEventListener("click", async () => {
          button.disabled = true;

          feedback.textContent =
            "Checking your enrollment with Access...";

          try {

            // ==================================================
            // READ-ONLY ENROLLMENT PREVIEW
            // ==================================================

            const previewResponse = await fetch(
              "/api/access/sync-member",
              {
                method: "GET",

                credentials: "same-origin",

                headers: {
                  "Accept": "application/json"
                },

                cache: "no-store"
              }
            );

            if (previewResponse.status === 401) {
              feedback.textContent =
                "Your login expired. Sign in and try again.";

              return;
            }

            const preview =
              await previewResponse.json();

            // ==================================================
            // VERIFY CURRENT ELIGIBILITY
            // ==================================================

            if (
              !previewResponse.ok ||
              preview.desired_access_status !== "OPEN"
            ) {
              feedback.textContent =
                preview.message ||
                "Access enrollment is not currently eligible.";

              button.disabled = false;

              return;
            }

            const currentStatus = String(
              preview.access?.member_status || ""
            ).toUpperCase();

            // ==================================================
            // MEMBERSHIP ALREADY OPEN
            // ==================================================

            if (
              preview.access?.perks_ready === true &&
              currentStatus === "OPEN"
            ) {
              window.location.replace(
                "/api/access/sso"
              );

              return;
            }

            // ==================================================
            // PREVENT DUPLICATE OR RESTRICTED IMPORTS
            // ==================================================

            if (
              [
                "SYNC_PENDING",
                "SUSPEND",
                "SUSPENDED",
                "CLOSED",
                "INACTIVE",
                "DISABLED"
              ].includes(currentStatus)
            ) {
              feedback.textContent =
                "Your Access membership requires review. Return to benefits or contact support.";

              return;
            }

            // ==================================================
            // VERIFY AMT CONFIGURATION
            // ==================================================

            if (
              preview.configuration?.valid !== true ||
              preview.configuration?.enabled !== true
            ) {
              feedback.textContent =
                "Access enrollment is not configured correctly. Contact Card Leo support.";

              return;
            }

            // ==================================================
            // REQUEST ENROLLMENT
            // ==================================================

            const response = await fetch(
              "/api/access/sync-member",
              {
                method: "POST",

                credentials: "same-origin",

                headers: {
                  "Content-Type": "application/json",
                  "Accept": "application/json"
                },

                body: JSON.stringify({
                  action: "open"
                })
              }
            );

            const data = await response.json();

            // ==================================================
            // CONFIRMED PROVIDER ENROLLMENT
            // ==================================================

            if (
              response.ok &&
              data.access?.perks_ready === true &&
              String(
                data.access?.member_status || ""
              ).toUpperCase() === "OPEN"
            ) {
              feedback.textContent =
                "Enrollment confirmed. Opening Access Perks...";

              window.location.replace(
                "/api/access/sso"
              );

              return;
            }

            // ==================================================
            // PROVIDER AUTHENTICATION FAILURE
            // ==================================================

            if (
              data.providerStatus === 401 ||
              data.providerStatus === 403
            ) {
              feedback.textContent =
                "Access rejected Card Leo's server authentication (HTTP " +
                data.providerStatus +
                "). Contact support to verify the Access AMT credential and permissions.";

              return;
            }

            // ==================================================
            // EXPIRED CARD LEO SESSION
            // ==================================================

            if (response.status === 401) {
              feedback.textContent =
                "Your login expired. Sign in and try again.";

              return;
            }

            // ==================================================
            // PROVIDER RESPONSE
            // ==================================================

            feedback.textContent =
              (
                data.message ||
                "Enrollment could not be confirmed."
              ) +
              (
                data.code
                  ? " Reference: " + data.code
                  : ""
              );

            if (
              response.status === 202 ||
              response.status === 409
            ) {
              return;
            }

          } catch {
            feedback.textContent =
              "Unable to check enrollment. Please try again later.";
          }

          button.disabled = false;
        });
      </script>
    `
    : "";

  return res.end(`
    <!doctype html>
    <html lang="en">

    <head>

      <meta charset="utf-8" />

      <meta
        name="viewport"
        content="width=device-width, initial-scale=1"
      />

      <meta
        name="robots"
        content="noindex, nofollow"
      />

      <title>
        Access Perks | Card Leo Rewards
      </title>

      <link
        rel="stylesheet"
        href="/style.css"
      />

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
          font-family: system-ui, Arial, sans-serif;
          color: #f8f3e7;

          background:
            radial-gradient(
              circle at top right,
              rgba(231,182,79,.15),
              transparent 40%
            ),
            #080808;
        }

        main {
          width: min(640px, 100%);
          padding: 32px;
          border: 1px solid rgba(231,182,79,.35);
          border-radius: 24px;
          background: #101010;
          box-shadow: 0 24px 70px rgba(0,0,0,.5);
        }

        h1 {
          margin-top: 0;
          color: #f7d98b;
        }

        p {
          line-height: 1.7;
        }

        .reference {
          color: #aaa;
          font-size: 13px;
          overflow-wrap: anywhere;
        }

        .button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          margin-top: 12px;
          padding: 13px 24px;
          border: 0;
          border-radius: 999px;
          color: #080808;
          font: inherit;
          font-weight: 800;
          text-decoration: none;

          background: linear-gradient(
            135deg,
            #f7d98b,
            #e7b64f
          );

          cursor: pointer;
        }

        .button:disabled {
          opacity: .6;
          cursor: wait;
        }

        #retryStatus {
          color: #f7d98b;
          overflow-wrap: anywhere;
        }

      </style>

    </head>

    <body>

      <main>

        <h1>
          Access Perks
        </h1>

        <p>
          ${escapeHtml(message)}
        </p>

        <p class="reference">
          Reference: ${escapeHtml(code)}
        </p>

        ${retryMarkup}

        <a
          class="button"
          href="${target}"
        >
          ${label}
        </a>

      </main>

    </body>

    </html>
  `);
}

// ============================================================
// ACCESS SSO CONFIGURATION
// ============================================================

function getAccessDealsSsoUrl() {
  return (
    getEnv("ACCESS_DEALS_SSO_URL") ||
    getEnv("ACCESS_SSO_URL") ||
    getEnv("ACCESS_REMOTE_LOGIN_URL")
  );
}

function validateSsoConfiguration() {
  const errors = {};

  const organizationKey =
    getOrganizationCustomerIdentifier();

  const programKey =
    getProgramCustomerIdentifier();

  const ssoUrl =
    getAccessDealsSsoUrl();

  if (!organizationKey) {
    errors.organizationKey =
      "Access organization identifier is missing.";
  }

  if (!programKey) {
    errors.programKey =
      "Access program identifier is missing.";
  }

  if (!ssoUrl) {
    errors.ssoUrl =
      "ACCESS_DEALS_SSO_URL is missing.";

  } else {
    try {
      const parsed = new URL(ssoUrl);

      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password
      ) {
        errors.ssoUrl =
          "ACCESS_DEALS_SSO_URL must use HTTPS.";
      }

    } catch {
      errors.ssoUrl =
        "ACCESS_DEALS_SSO_URL is invalid.";
    }
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    errors,

    organizationKey,

    programKey,

    ssoUrl,
  };
}

// ============================================================
// EXISTING ACCESS CVT CALCULATION
// ============================================================

function normalizeAccessSsoKey(value) {
  return normalizeString(value).toUpperCase();
}

function buildCvtSource({
  organizationKey,
  programKey,
  memberKey,
}) {
  const normalizedOrganizationKey =
    normalizeAccessSsoKey(organizationKey);

  const normalizedProgramKey =
    normalizeAccessSsoKey(programKey);

  const normalizedMemberKey =
    normalizeAccessSsoKey(memberKey);

  if (!normalizedOrganizationKey) {
    throw new Error(
      "Access organization key is required for SSO."
    );
  }

  if (!normalizedProgramKey) {
    throw new Error(
      "Access program key is required for SSO."
    );
  }

  if (!normalizedMemberKey) {
    throw new Error(
      "Access member key is required for SSO."
    );
  }

  return [
    normalizedOrganizationKey,
    normalizedProgramKey,
    normalizedMemberKey,
  ].join("-");
}

function generateAccessCvt({
  organizationKey,
  programKey,
  memberKey,
}) {
  const source = buildCvtSource({
    organizationKey,
    programKey,
    memberKey,
  });

  return crypto
    .createHash("sha256")
    .update(source, "utf8")
    .digest("hex");
}

// ============================================================
// BUILD ACCESS LAUNCH URL
// ============================================================

function buildAccessLaunchUrl({
  ssoUrl,
  cvt,
}) {
  const url = new URL(ssoUrl);

  url.searchParams.set("cvt", cvt);

  const finalUrl = url.toString();

  if (
    finalUrl.length >
    MAX_REDIRECT_URL_LENGTH
  ) {
    throw new Error(
      "Access SSO launch URL exceeds the allowed length."
    );
  }

  return finalUrl;
}

// ============================================================
// ACCESS PERKS HANDLER
// ============================================================

export function createAccessSsoHandler({

  authenticate =
    getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  getConfiguration =
    validateSsoConfiguration,

} = {}) {

  return async function handler(req, res) {

    // --------------------------------------------------------
    // PRIVATE RESPONSE HEADERS
    // --------------------------------------------------------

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

    // --------------------------------------------------------
    // REQUEST METHOD
    // --------------------------------------------------------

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

      // ------------------------------------------------------
      // AUTHENTICATE CARD LEO MEMBER
      // ------------------------------------------------------

      const context =
        await authenticate(req);

      const identity =
        context?.member;

      const eligibility =
        context?.entitlements;

      if (
        !identity?.id ||
        !eligibility ||

        !["regular", "founder"].includes(
          eligibility.membershipType
        ) ||

        [
          "canAccessPortal",
          "canUseBenefits",
          "membershipActive",
          "isLifetimeFounder",
        ].some(
          (key) =>
            typeof eligibility[key] !== "boolean"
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

      // ------------------------------------------------------
      // VERIFY MEMBERSHIP ELIGIBILITY
      // ------------------------------------------------------

      if (
        !eligibility.canAccessPortal ||
        !eligibility.canUseBenefits ||
        !eligibility.membershipActive ||

        (
          eligibility.membershipType === "founder" &&
          !eligibility.isLifetimeFounder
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

      // ------------------------------------------------------
      // LOAD CURRENT MEMBER RECORD
      // ------------------------------------------------------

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
        member?.id !== identity.id
      ) {
        return sendError(
          req,
          res,
          503,

          "MEMBER_ACCESS_UNAVAILABLE",

          "Unable to retrieve your Access membership."
        );
      }

      // ------------------------------------------------------
      // CURRENT ACCESS STATUS AND IDENTIFIER
      // ------------------------------------------------------

      const status = normalizeString(
        member.access_member_status
      ).toUpperCase();

      // Tokenized SSO's CVT uses the customer identifier.
      // The Offers API provider member key is checked independently.

      const memberKey =
        getCustomerIdentifier(member);

      const blockedStatuses = [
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
      ];

      // ------------------------------------------------------
      // VERIFY CURRENT MEMBERSHIP SNAPSHOT
      // ------------------------------------------------------

      if (
        [
          "status",
          "payment_status",
          "membership_status",
          "approval_status",
          "account_status",
          "access_member_status",
        ].some(
          key =>
            normalizeString(member[key]).toLowerCase() !==
            normalizeString(identity[key]).toLowerCase()
        ) ||

        blockedStatuses.includes(
          normalizeString(
            member.account_status
          ).toLowerCase()
        ) ||

        memberKey !==
          getCustomerIdentifier(identity) ||

        getProviderMemberKey(member) !==
          getProviderMemberKey(identity) ||

        (member.access_perks_ready === true) !==
          (identity.access_perks_ready === true)
      ) {
        return sendError(
          req,
          res,
          503,

          "MEMBER_SNAPSHOT_CHANGED",

          "Your membership changed. Please try again."
        );
      }

      // ------------------------------------------------------
      // ACCESS ENROLLMENT STATUS
      // ------------------------------------------------------

      if (status !== OPEN_STATUS) {
        const blocked = [
          "SUSPEND",
          "SUSPENDED",
          "CLOSED",
          "INACTIVE",
          "DISABLED",
        ].includes(status);

        const review =
          enrollmentNeedsReview(member, status);

        const providerStatus =
          savedProviderStatus(member);

        const retryAllowed =
          !blocked &&
          !review &&
          [
            "",
            "PENDING",
            "NOT_SYNCED",
            "SYNC_FAILED",
          ].includes(status);

        const message = blocked

          ? "Your Access Perks membership is suspended or inactive. Contact Card Leo support or return to benefits."

          : review

            ? "Access Perks enrollment is awaiting provider confirmation or reconciliation. Return to benefits or contact support."

            : providerStatus

              ? "Your Card Leo account is active. Access rejected server authentication (HTTP " +
                providerStatus +
                "). Card Leo support must verify the AMT credential and permissions. Retry after the configuration is corrected."

              : retryAllowed

                ? "Your Card Leo account is active. Access Perks enrollment can be checked below."

                : "Your Access Perks membership is not currently open.";

        return sendError(
          req,
          res,
          403,

          "ACCESS_MEMBER_NOT_OPEN",

          message,

          {
            accessMemberStatus:
              status || "NOT_SYNCED",

            providerStatus,

            retryAllowed,

            memberKeyAvailable:
              Boolean(getProviderMemberKey(member)),
          }
        );
      }

      // ------------------------------------------------------
      // ACCESS READINESS
      // ------------------------------------------------------

      if (
        member.access_perks_ready === false
      ) {
        return sendError(
          req,
          res,
          403,

          "ACCESS_PERKS_NOT_READY",

          "Your Access Perks enrollment is still being finalized."
        );
      }

      // ------------------------------------------------------
      // VERIFY PERMANENT MEMBER IDENTIFIER
      // ------------------------------------------------------

      if (!validCustomerIdentifier(memberKey)) {
        return sendError(
          req,
          res,
          403,

          "ACCESS_MEMBER_IDENTIFIER_MISSING",

          "Your Access Perks member identifier has not been saved."
        );
      }

      // ------------------------------------------------------
      // VALIDATE SSO CONFIGURATION
      // ------------------------------------------------------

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

      // ------------------------------------------------------
      // GENERATE ACCESS PERKS LAUNCH URL
      // ------------------------------------------------------

      const cvt = generateAccessCvt({
        organizationKey:
          config.organizationKey,

        programKey:
          config.programKey,

        memberKey,
      });

      const launchUrl = buildAccessLaunchUrl({
        ssoUrl:
          config.ssoUrl,

        cvt,
      });

      // ------------------------------------------------------
      // JSON RESPONSE MODE
      // ------------------------------------------------------

      if (wantsJsonResponse(req)) {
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

            member: {

              id:
                member.id,

              email:
                normalizeString(member.email),

              firstName:
                normalizeString(member.first_name),

              lastName:
                normalizeString(member.last_name),

              fullName:
                normalizeString(member.full_name) ||

                [
                  member.first_name,
                  member.last_name,
                ]
                  .map(normalizeString)
                  .filter(Boolean)
                  .join(" "),

              status:
                normalizeString(member.status),

              paymentStatus:
                normalizeString(member.payment_status),

              membershipStatus:
                normalizeString(member.membership_status),

              accessMemberIdentifier:
                memberKey,

              accessMemberStatus:
                status,

              accessPerksReady:
                member.access_perks_ready === true,

            },

            access: {

              memberIdentifier:
                memberKey,

              status,

              perksReady:
                true,

              memberKeyAvailable:
                Boolean(getProviderMemberKey(member)),

            },

            launchUrl,

            redirect:
              launchUrl,

            generatedAt:
              new Date().toISOString(),
          }
        );
      }

      // ------------------------------------------------------
      // LAUNCH ACCESS PERKS
      // ------------------------------------------------------

      res.statusCode = 302;

      res.setHeader(
        "Location",
        launchUrl
      );

      return res.end();

    } catch (error) {

      // ------------------------------------------------------
      // INVALID OR EXPIRED MEMBER LOGIN
      // ------------------------------------------------------

      if (error?.status === 401) {
        return sendError(
          req,
          res,
          401,

          "MEMBER_LOGIN_REQUIRED",

          "Please sign in before opening Access Perks."
        );
      }

      // ------------------------------------------------------
      // UNEXPECTED PROVIDER OR SERVER ERROR
      // ------------------------------------------------------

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
// DEFAULT HANDLER
// ============================================================

export default createAccessSsoHandler();

// ============================================================
// EXISTING HELPER EXPORTS
// ============================================================

export {
  normalizeAccessSsoKey,
  buildCvtSource,
  generateAccessCvt,
  buildAccessLaunchUrl,
  getAccessDealsSsoUrl,
  validateSsoConfiguration,
};
