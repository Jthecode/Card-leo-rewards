// api/access/sso.js
// ============================================================
// CARD LEO REWARDS
// FILE 105 — ACCESS PERKS SSO
// ============================================================
//
// GET /api/access/sso
// GET /api/access/sso?format=json
//
// Supports:
// - Verified Card Leo member authentication
// - Regular and lifetime founder memberships
// - Access member enrollment verification
// - Secure Access Perks launch
// - JSON responses
// - Member-friendly error pages
//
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

// ============================================================
// CONFIGURATION
// ============================================================

const DEFAULT_PORTAL_URL = "/portal/benefits.html";
const DEFAULT_LOGIN_URL = "/login.html";
const MAX_REDIRECT_URL_LENGTH = 2048;

// ============================================================
// GENERAL UTILITIES
// ============================================================

function normalizeString(value) {
  return typeof value === "string" ||
    typeof value === "number"
    ? String(value).trim()
    : "";
}

function getEnv(name, fallback = "") {
  return normalizeString(process.env[name]) ||
    fallback;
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
// JSON RESPONSES
// ============================================================

function sendJson(res, status, payload) {
  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  return res.end(
    JSON.stringify(payload)
  );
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
// MEMBER-FRIENDLY ERROR RESPONSES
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

  return res.end(`
    <!doctype html>
    <html lang="en">

    <head>

      <meta charset="utf-8" />

      <meta
        name="viewport"
        content="width=device-width, initial-scale=1"
      />

      <title>
        Access Perks | Card Leo Rewards
      </title>

      <meta
        name="robots"
        content="noindex, nofollow"
      />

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
          margin-top: 18px;
          padding: 13px 24px;
          border-radius: 999px;
          color: #080808;
          font-weight: 800;
          text-decoration: none;
          background: linear-gradient(
            135deg,
            #f7d98b,
            #e7b64f
          );
        }

      </style>

    </head>

    <body>

      <main>

        <h1>Access Perks</h1>

        <p>
          ${escapeHtml(message)}
        </p>

        <p class="reference">
          Reference: ${escapeHtml(code)}
        </p>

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
// ACCESS PERKS SSO CONFIGURATION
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
    valid: Object.keys(errors).length === 0,

    errors,

    organizationKey,

    programKey,

    ssoUrl,
  };
}

// ============================================================
// EXISTING ACCESS PROVIDER SSO CALCULATION
// ============================================================

function normalizeAccessSsoKey(value) {
  return normalizeString(value)
    .toUpperCase();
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

  url.searchParams.set(
    "cvt",
    cvt
  );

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

  return async function handler(
    req,
    res
  ) {

    // --------------------------------------------------------
    // Private response headers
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
    // Validate request method
    // --------------------------------------------------------

    if (req.method !== "GET") {

      res.setHeader(
        "Allow",
        "GET"
      );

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
      // Authenticate existing Card Leo member
      // ------------------------------------------------------

      const context =
        await authenticate(req);

      const identity =
        context?.member;

      const eligibility =
        context?.entitlements;

      if (
        !identity?.id ||
        !eligibility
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
      // Verify active membership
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
      // Load current Supabase member record
      // ------------------------------------------------------

      const client =
        await getClient();

      const {
        data: member,
        error,
      } = await client

        .from("signups")

        .select("*")

        .eq(
          "id",
          identity.id
        )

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
      // Current Access membership information
      // ------------------------------------------------------

      const status = normalizeString(
        member.access_member_status
      ).toUpperCase();

      const memberKey = normalizeString(
        member.access_member_identifier
      );

      // ------------------------------------------------------
      // Verify membership snapshot
      // ------------------------------------------------------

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

      if (
        [
          "status",
          "payment_status",
          "membership_status",
          "access_member_status",
        ].some(
          key =>
            normalizeString(
              member[key]
            ).toLowerCase() !==

            normalizeString(
              identity[key]
            ).toLowerCase()
        ) ||

        blockedStatuses.includes(
          normalizeString(
            member.account_status
          ).toLowerCase()
        ) ||

        memberKey !== normalizeString(
          identity.access_member_identifier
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

      // ------------------------------------------------------
      // Access provider enrollment status
      // ------------------------------------------------------

      if (status !== OPEN_STATUS) {

        const syncNeedsAttention =
          status === "SYNC_FAILED" ||
          status === "SYNC_PENDING";

        const message = syncNeedsAttention

          ? "Your Card Leo account is active, but Access Perks enrollment needs provider confirmation. Contact Card Leo support to complete synchronization."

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
          }
        );
      }

      // ------------------------------------------------------
      // Verify Access Perks readiness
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
      // Verify permanent Access member identifier
      // ------------------------------------------------------

      if (!memberKey) {
        return sendError(
          req,
          res,
          403,

          "ACCESS_MEMBER_IDENTIFIER_MISSING",

          "Your Access Perks member identifier has not been saved."
        );
      }

      // ------------------------------------------------------
      // Validate server configuration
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
      // Create provider-authorized launch URL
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
      // JSON response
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
      // Redirect member into Access Perks
      // ------------------------------------------------------

      res.statusCode = 302;

      res.setHeader(
        "Location",
        launchUrl
      );

      return res.end();

    } catch (error) {

      // ------------------------------------------------------
      // Expired or invalid member session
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
      // Unexpected provider or server error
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