/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 1 — api/access/sso.js
 * ============================================================================
 *
 * ACCESS DEVELOPMENT
 * PRODUCTION ACCESS PERKS SINGLE SIGN-ON
 *
 * Confirmed production configuration:
 *
 * Organization Customer Identifier: 2002479
 * Program Customer Identifier:      200783
 *
 * CVT source:
 *
 * OCID-PCID-MCID
 *
 * Production endpoint:
 *
 * https://cardleo.accessperks.com/director
 *
 * Authentication:
 *
 * SHA-256 using UTF-8 input and hexadecimal output.
 *
 * IMPORTANT
 *
 * - Preserve the exact saved member customer identifier.
 * - Authenticate the member before generating a CVT.
 * - Require active Card Leo membership.
 * - Require confirmed Access membership.
 * - Never accept a caller-supplied member identifier.
 * - Never log generated CVTs.
 * - Never automatically repeat unresolved enrollment requests.
 * - Production Access Deals site only.
 * ============================================================================
 */

import {
  createHash,
} from "node:crypto";

import {

  getAccessEnvironment,

  getOrganizationCustomerIdentifier,

  getProgramCustomerIdentifier,

  OPEN_STATUS,

} from "../../lib/access-amt.js";

import {

  getAuthenticatedMember,

} from "../../lib/member-entitlements.js";


/* ============================================================================
   PRODUCTION CONFIGURATION
============================================================================ */

const ENDPOINT =
  "https://cardleo.accessperks.com/director";

const BENEFITS =
  "/portal/benefits.html";


/* ============================================================================
   STRING NORMALIZATION
============================================================================ */

const clean = value =>

  ["string", "number"].includes(typeof value)

    ? String(value).trim()

    : "";


const upper = value =>

  clean(value).toUpperCase();


/* ============================================================================
   BLOCKED ACCOUNT STATUSES
============================================================================ */

const blocked = new Set([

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

  "PAUSED",

  "DELETED",

  "FRAUD",

]);


/* ============================================================================
   ACCESS SSO KEY NORMALIZATION

   Preserve the exact capitalization of the saved identifier.

   Do not uppercase or lowercase the MCID before generating
   the Access CVT.
============================================================================ */

export const normalizeAccessSsoKey = clean;


/* ============================================================================
   ACCESS DEALS SSO URL

   Use the configured production URL when present.

   Fall back to Austin's confirmed production endpoint.
============================================================================ */

export function getAccessDealsSsoUrl() {

  return (

    clean(
      process.env.ACCESS_DEALS_SSO_URL
    ) ||

    clean(
      process.env.ACCESS_SSO_URL
    ) ||

    clean(
      process.env.ACCESS_REMOTE_LOGIN_URL
    ) ||

    ENDPOINT

  );

}


/* ============================================================================
   VALIDATE PRODUCTION SSO CONFIGURATION
============================================================================ */

export function validateSsoConfiguration() {

  const organizationKey = clean(

    getOrganizationCustomerIdentifier()

  );


  const programKey = clean(

    getProgramCustomerIdentifier()

  );


  const ssoUrl = getAccessDealsSsoUrl();


  const valid =

    process.env.VERCEL_ENV === "production" &&

    getAccessEnvironment() === "production" &&

    organizationKey === "2002479" &&

    programKey === "200783" &&

    ssoUrl === ENDPOINT;


  return {

    valid,

    organizationKey,

    programKey,

    ssoUrl,

  };

}


/* ============================================================================
   MEMBER CUSTOMER IDENTIFIER

   Retrieve the member's saved Access identifier.

   The identifier used for SSO must match the identifier
   submitted during Access enrollment.
============================================================================ */

function mcid(member) {

  const saved = clean(

    member.access_member_identifier

  );


  const customer = clean(

    member.member_customer_identifier

  );


  const key = clean(

    member.access_member_key

  );


  const identifier = saved || customer;


  /* Detect inconsistent saved identifiers */

  if (

    (

      saved &&

      customer &&

      saved !== customer

    ) ||

    (

      key &&

      key !== identifier

    )

  ) {

    return "";

  }


  return identifier;

}


/* ============================================================================
   VALIDATE MEMBER CUSTOMER IDENTIFIER
============================================================================ */

function validId(identifier) {

  return (

    Boolean(identifier) &&

    identifier.length <= 64 &&

    ![".", ".."].includes(identifier) &&

    !/[\s\x00-\x1f\x7f]/.test(identifier)

  );

}


/* ============================================================================
   BUILD ACCESS CVT SOURCE

   Confirmed format:

   2002479-200783-MCID

   The MCID must retain its original capitalization.
============================================================================ */

export function buildCvtSource({

  organizationKey,

  programKey,

  memberKey,

}) {

  const identifier = clean(memberKey);


  if (

    clean(organizationKey) !== "2002479" ||

    clean(programKey) !== "200783" ||

    !validId(identifier)

  ) {

    throw new Error(
      "Invalid Access identifiers"
    );

  }


  return "2002479-200783-" + identifier;

}


/* ============================================================================
   GENERATE ACCESS CVT

   Server-side SHA-256 generation.

   Never log or persist the generated authentication token.
============================================================================ */

export function generateAccessCvt(options) {

  return createHash("sha256")

    .update(

      buildCvtSource(options),

      "utf8"

    )

    .digest("hex");

}


/* ============================================================================
   BUILD PRODUCTION ACCESS PERKS LAUNCH URL
============================================================================ */

export function buildAccessLaunchUrl({

  ssoUrl,

  cvt,

}) {

  if (

    ssoUrl !== ENDPOINT ||

    !/^[a-f0-9]{64}$/.test(cvt)

  ) {

    throw new Error(
      "Invalid Access launch"
    );

  }


  return ENDPOINT + "?cvt=" + cvt;

}


/* ============================================================================
   ENROLLMENT CONTROLS

   These controls are displayed when the member is eligible
   for Card Leo benefits but Access enrollment still needs
   confirmation.

   GET checks the current enrollment status.

   POST explicitly requests enrollment.

   An unresolved provider import must never be
   automatically submitted again.
============================================================================ */

function enrollmentControls() {

  const check =
    document.getElementById("check");


  const activate =
    document.getElementById("activate");


  const feedback =
    document.getElementById("feedback");


  async function sync(open) {

    if (

      check.disabled ||

      (open && activate.hidden)

    ) {

      return;

    }


    check.disabled = true;

    activate.hidden = true;

    feedback.textContent =
      "Checking enrollment…";


    try {

      const response = await fetch(

        "/api/access/sync-member",

        {

          method: open ? "POST" : "GET",

          cache: "no-store",

          credentials: "same-origin",

          headers: {

            Accept: "application/json",

            "Content-Type": "application/json",

          },

          body: open

            ? JSON.stringify({

                action: "open",

              })

            : undefined,

        }

      );


      /* Session expired */

      if (response.status === 401) {

        return location.replace(
          "/login.html"
        );

      }


      const data = await response.json();


      const status = String(

        data.access?.member_status || ""

      ).toUpperCase();


      /* Existing enrollment awaiting confirmation */

      if (

        response.status === 202 ||

        data.access?.reconciliation_required ||

        status === "SYNC_PENDING" ||

        [

          "ACCESS_AMT_IMPORT_PENDING",

          "ACCESS_SYNC_PENDING_REVIEW",

          "ACCESS_SYNC_REVIEW_REQUIRED",

        ].includes(data.code)

      ) {

        feedback.textContent =

          "Confirmation pending. Contact Card Leo support before retrying.";

      }


      /* Enrollment status request failed */

      else if (!response.ok) {

        feedback.textContent =

          data.message ||

          "Unable to verify enrollment.";

      }


      /* Enrollment confirmed */

      else if (

        (

          open &&

          [

            "ACCESS_SYNC_COMPLETE",

            "ACCESS_ALREADY_SYNCED",

          ].includes(data.code)

        ) ||

        (

          status === "OPEN" &&

          data.access?.perks_ready === true

        )

      ) {

        location.replace(
          "/api/access/sso"
        );

      }


      /* Member is eligible to request enrollment */

      else if (

        !open &&

        data.desired_access_status === "OPEN" &&

        data.configuration?.valid === true &&

        data.configuration?.enabled === true

      ) {

        activate.hidden = false;


        feedback.textContent =

          "Select Activate Access Perks to request enrollment.";

      }


      /* Enrollment cannot currently be confirmed */

      else {

        feedback.textContent =

          "Enrollment is unconfirmed. Contact Card Leo support.";

      }

    } catch {

      feedback.textContent =

        "Unable to confirm enrollment. Check status before retrying.";

    } finally {

      check.disabled = false;

    }

  }


  check.onclick = () => sync(false);

  activate.onclick = () => sync(true);

}


/* ============================================================================
   CREATE ACCESS SSO HANDLER

   Supports:

   /api/access/sso
   /api/access/sso?format=json

   Shared handler support for:

   /api/access/sso-link
============================================================================ */

export function createAccessSsoHandler({

  authenticate = getAuthenticatedMember,


  getClient = async () =>

    (

      await import(
        "../../lib/supabase-admin.js"
      )

    ).supabaseAdmin,


  getConfiguration = validateSsoConfiguration,


  linkOnly = false,

} = {}) {


  return async function handler(req, res) {


    /* ========================================================================
       SECURITY HEADERS
    ======================================================================== */

    res.setHeader(

      "Cache-Control",

      "private, no-store"

    );


    res.setHeader(

      "Vary",

      "Cookie, Authorization, Accept"

    );


    res.setHeader(

      "Referrer-Policy",

      "no-referrer"

    );


    res.setHeader(

      "X-Content-Type-Options",

      "nosniff"

    );


    res.setHeader(

      "X-Robots-Tag",

      "noindex, nofollow"

    );


    /* ========================================================================
       DETERMINE RESPONSE FORMAT
    ======================================================================== */

    const accept = clean(

      req.headers?.accept

    ).toLowerCase();


    const json =

      linkOnly ||

      upper(req.query?.format) === "JSON" ||

      (

        accept.includes("application/json") &&

        !accept.includes("text/html")

      );


    /* ========================================================================
       JSON RESPONSE
    ======================================================================== */

    function reply(status, body) {

      res.statusCode = status;


      res.setHeader(

        "Content-Type",

        "application/json; charset=utf-8"

      );


      return res.end(

        JSON.stringify(body)

      );

    }


    /* ========================================================================
       ERROR RESPONSE
    ======================================================================== */

    function fail(

      status,

      code,

      message,

      extra = {}

    ) {


      /* JSON error */

      if (json) {

        return reply(status, {

          success: false,

          ok: false,

          code,

          message,

          benefitsPage: BENEFITS,

          ...extra,

        });

      }


      /* HTML error */

      res.statusCode = status;


      res.setHeader(

        "Content-Type",

        "text/html; charset=utf-8"

      );


      const controls =

        code === "ACCESS_MEMBER_NOT_OPEN"

          ?

            '<button id="check">' +

              'Check enrollment status' +

            '</button>' +

            '<button id="activate" hidden>' +

              'Activate Access Perks' +

            '</button>' +

            '<p id="feedback" role="status"></p>' +

            '<script>(' +

              enrollmentControls.toString() +

            ')()</script>'

          : "";


      return res.end(

        '<!doctype html>' +

        '<html lang="en">' +

        '<head>' +

        '<meta charset="utf-8">' +

        '<meta name="viewport" ' +
        'content="width=device-width,initial-scale=1">' +

        '<title>Access Perks | Card Leo Rewards</title>' +

        '<style>' +

        'body{' +

          'background:#090909;' +

          'color:#ffffff;' +

          'font:18px/1.6 system-ui;' +

        '}' +

        'main{' +

          'max-width:680px;' +

          'margin:8vh auto;' +

          'padding:2rem;' +

          'border:1px solid #645333;' +

          'border-radius:24px;' +

          'background:#101010;' +

        '}' +

        'h1,a{' +

          'color:#f6d37e;' +

        '}' +

        'button{' +

          'background:#f6d37e;' +

          'color:#090909;' +

          'border:0;' +

          'border-radius:30px;' +

          'padding:15px 24px;' +

          'font-weight:bold;' +

          'cursor:pointer;' +

          'margin:8px 8px 8px 0;' +

        '}' +

        'button:disabled{' +

          'opacity:.6;' +

          'cursor:wait;' +

        '}' +

        'small{' +

          'overflow-wrap:anywhere;' +

          'color:#aaaaaa;' +

        '}' +

        '#feedback{' +

          'color:#f6d37e;' +

        '}' +

        '</style>' +

        '</head>' +

        '<body>' +

        '<main>' +

        '<h1>Access Perks</h1>' +

        '<p>' +

          message +

        '</p>' +

        '<p><small>Reference: ' +

          code +

        '</small></p>' +

        controls +

        (

          status === 401

            ?

              '<a href="/login.html">' +

                'Sign in' +

              '</a>'

            :

              '<a href="' + BENEFITS + '">' +

                'Back to benefits' +

              '</a>'

        ) +

        '</main>' +

        '</body>' +

        '</html>'

      );

    }


    /* ========================================================================
       VALIDATE HTTP METHOD
    ======================================================================== */

    if (

      req.method !== "GET" &&

      !(

        linkOnly &&

        req.method === "POST"

      )

    ) {

      res.setHeader(

        "Allow",

        linkOnly ? "GET, POST" : "GET"

      );


      return fail(

        405,

        "METHOD_NOT_ALLOWED",

        "Unsupported request method."

      );

    }


    try {


      /* ======================================================================
         AUTHENTICATE CARD LEO MEMBER

         Member identity must come from the authenticated
         server-side session.
      ====================================================================== */

      const {

        member: identity,

        entitlements: e,

      } = await authenticate(req) || {};


      if (

        !identity?.id ||

        !e ||

        ![

          "regular",

          "founder",

        ].includes(e.membershipType) ||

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

        return fail(

          503,

          "MEMBER_ACCESS_UNAVAILABLE",

          "Unable to verify your membership."

        );

      }


      /* ======================================================================
         VERIFY CARD LEO MEMBERSHIP ELIGIBILITY

         Support both regular members and verified lifetime
         Founder memberships.
      ====================================================================== */

      if (

        !e.canAccessPortal ||

        !e.canUseBenefits ||

        !e.membershipActive ||

        (

          e.membershipType === "founder" &&

          !e.isLifetimeFounder

        )

      ) {

        return fail(

          403,

          "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

          "An active membership is required."

        );

      }


      /* ======================================================================
         RETRIEVE CURRENT MEMBER RECORD
      ====================================================================== */

      const client = await getClient();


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

        !member ||

        member.id !== identity.id

      ) {

        return fail(

          503,

          "MEMBER_ACCESS_UNAVAILABLE",

          "Unable to retrieve your membership."

        );

      }


      /* ======================================================================
         VERIFY MEMBERSHIP SNAPSHOT

         Prevent a changed or suspended membership from
         launching Access using stale authentication data.
      ====================================================================== */

      const fields = [

        "status",

        "payment_status",

        "membership_status",

        "approval_status",

        "account_status",

        "access_member_status",

      ];


      if (

        fields.some(

          key =>

            upper(member[key]) !==

            upper(identity[key])

        ) ||

        (

          member.access_perks_ready === true

        ) !==

        (

          identity.access_perks_ready === true

        ) ||

        mcid(member) !== mcid(identity)

      ) {

        return fail(

          503,

          "MEMBER_SNAPSHOT_CHANGED",

          "Your membership changed. Please try again."

        );

      }


      /* ======================================================================
         ACCOUNT RESTRICTIONS
      ====================================================================== */

      const status = upper(

        member.access_member_status

      );


      if (

        blocked.has(

          upper(member.account_status)

        ) ||

        blocked.has(

          upper(member.status)

        )

      ) {

        return fail(

          403,

          "ACCESS_MEMBER_SUSPENDED",

          "Contact Card Leo support about your account."

        );

      }


      /* ======================================================================
         VERIFY PRODUCTION SSO CONFIGURATION
      ====================================================================== */

      const config = await getConfiguration();


      if (

        !config?.valid ||

        config.ssoUrl !== ENDPOINT ||

        clean(config.organizationKey) !==
          "2002479" ||

        clean(config.programKey) !==
          "200783"

      ) {

        return fail(

          503,

          "ACCESS_SSO_NOT_CONFIGURED",

          "Access Perks requires the live Card Leo SSO configuration."

        );

      }


      /* ======================================================================
         VERIFY ACCESS DEVELOPMENT ENROLLMENT

         Access must confirm OPEN membership before
         the member can launch the hosted Deals site.
      ====================================================================== */

      if (

        status !== upper(OPEN_STATUS) ||

        member.access_perks_ready !== true ||

        clean(member.access_sync_error)

      ) {

        return fail(

          403,

          "ACCESS_MEMBER_NOT_OPEN",

          "Your Access Perks enrollment needs confirmation.",

          {

            accessMemberStatus:

              status || "NOT_SYNCED",

          }

        );

      }


      /* ======================================================================
         RETRIEVE EXACT MEMBER CUSTOMER IDENTIFIER

         The saved MCID is used without changing its case.
      ====================================================================== */

      const memberKey = mcid(member);


      if (!validId(memberKey)) {

        return fail(

          403,

          "ACCESS_MEMBER_IDENTIFIER_MISSING",

          "Your Access identifier is missing or inconsistent. Contact Card Leo support."

        );

      }


      /* ======================================================================
         GENERATE ACCESS CVT

         SHA-256 of:

         2002479-200783-MCID
      ====================================================================== */

      const cvt = generateAccessCvt({

        ...config,

        memberKey,

      });


      /* ======================================================================
         BUILD CONFIRMED PRODUCTION LAUNCH URL
      ====================================================================== */

      const launchUrl = buildAccessLaunchUrl({

        ssoUrl: config.ssoUrl,

        cvt,

      });


      /* ======================================================================
         JSON RESPONSE

         Supports the existing API response structure
         and compatibility with sso-link.js.
      ====================================================================== */

      if (json) {

        return reply(200, {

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


          ...(linkOnly

            ? {

                cached: false,

                access_sso_url: launchUrl,

                sso_url: launchUrl,

                url: launchUrl,

                access_perks_url:

                  "https://cardleo.accessperks.com/",

                customer_service_phone:

                  clean(

                    process.env.ACCESS_CUSTOMER_SERVICE_PHONE

                  ),

                message:

                  "Access Perks link ready.",

              }

            : {}),

        });

      }


      /* ======================================================================
         PRODUCTION SINGLE SIGN-ON REDIRECT

         Authenticated members are redirected directly
         to Card Leo's hosted Access Perks Deals website.
      ====================================================================== */

      res.statusCode = 302;


      res.setHeader(

        "Location",

        launchUrl

      );


      return res.end();


    } catch (error) {


      /* ======================================================================
         AUTHENTICATION REQUIRED
      ====================================================================== */

      if (error?.status === 401) {

        return fail(

          401,

          "MEMBER_LOGIN_REQUIRED",

          "Please sign in."

        );

      }


      /* ======================================================================
         ACCESS FORBIDDEN
      ====================================================================== */

      if (error?.status === 403) {

        return fail(

          403,

          "ACCESS_SYNC_FORBIDDEN",

          "Access denied."

        );

      }


      /* ======================================================================
         SAFE GENERIC ERROR

         Never return raw provider errors, generated CVTs,
         database credentials or authentication secrets.
      ====================================================================== */

      return fail(

        503,

        "ACCESS_SSO_FAILED",

        "Unable to open Access Perks right now."

      );

    }

  };

}


/* ============================================================================
   DEFAULT VERCEL API HANDLER
============================================================================ */

export default createAccessSsoHandler();