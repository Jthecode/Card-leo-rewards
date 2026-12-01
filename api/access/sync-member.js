// api/access/sync-member.js
// ============================================================
// CARD LEO REWARDS
// FILE 106 — ACCESS AMT MEMBER SYNCHRONIZATION
// ============================================================
//
// GET  /api/access/sync-member
// POST /api/access/sync-member
//
// Supports:
// - Verified member authentication
// - Administrator member management
// - Regular and lifetime founder memberships
// - Access OPEN and SUSPEND status
// - Failed synchronization retries
// - Pending provider confirmation
// - Concurrent request protection
// - Secure Supabase status updates
//
// ============================================================

import {
  OPEN_STATUS,
  SUSPEND_STATUS,
  buildMemberCustomerIdentifier,
  getVerifiedAccessMemberState,
  safeSyncMemberAccessState,
  validateAccessAmtConfiguration,
} from "../../lib/access-amt.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  authenticateAdmin,
  ADMIN_PERMISSIONS,
} from "../../lib/admin-auth.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

// ============================================================
// CONFIGURATION
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const IN_PROGRESS =
  "ACCESS_SYNC_IN_PROGRESS";

const PENDING =
  "ACCESS_AMT_IMPORT_PENDING";

// ============================================================
// GENERAL UTILITIES
// ============================================================

function text(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

function status(value) {
  return text(value).toUpperCase();
}

// ============================================================
// API RESPONSES
// ============================================================

function reply(
  res,
  httpStatus,
  code,
  message,
  extra = {}
) {
  res.statusCode = httpStatus;

  return res.end(
    JSON.stringify({
      success:
        httpStatus >= 200 &&
        httpStatus < 300,

      ok:
        httpStatus >= 200 &&
        httpStatus < 300,

      code,

      message,

      ...extra,
    })
  );
}

// ============================================================
// SAFE MEMBER RESPONSE
// ============================================================

function safeMember(member) {
  return {
    id: member.id,

    first_name:
      text(member.first_name),

    last_name:
      text(member.last_name),

    email:
      text(member.email),

    status:
      text(member.status),

    payment_status:
      text(member.payment_status),

    membership_status:
      text(member.membership_status),

    access_member_identifier:
      text(member.access_member_identifier),

    access_member_status:
      text(member.access_member_status),

    access_perks_ready:
      member.access_perks_ready === true,

    access_synced_at:
      member.access_synced_at || null,
  };
}

// ============================================================
// REQUEST VALIDATION
// ============================================================

function readInput(req) {
  let body = req.body ?? {};

  if (typeof body === "string") {
    if (body.length > 4096) {
      throw new Error("Invalid request body.");
    }

    body = JSON.parse(body);
  }

  const query = req.query ?? {};

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||

    !query ||
    typeof query !== "object" ||
    Array.isArray(query)
  ) {
    throw new Error("Invalid request input.");
  }

  const input = {
    ...query,
    ...body,
  };

  const allowed = new Set([
    "id",
    "member_id",
    "memberId",
    "email",
    "email_address",
    "emailAddress",
    "action",
    "dry_run",
    "dryRun",
    "debug",
  ]);

  if (
    Object.keys(input).some(
      key => !allowed.has(key)
    )
  ) {
    throw new Error(
      "Invalid synchronization option."
    );
  }

  const ids = [
    input.id,
    input.member_id,
    input.memberId,
  ].filter(
    value => value != null
  );

  const emails = [
    input.email,
    input.email_address,
    input.emailAddress,
  ].filter(
    value => value != null
  );

  if (
    ids.some(
      value =>
        !UUID.test(text(value))
    ) ||

    emails.some(
      value =>
        !/^[^\s@%_]+@[^\s@%_]+\.[^\s@%_]+$/.test(
          text(value)
        )
    ) ||

    new Set(
      ids.map(
        value =>
          text(value).toLowerCase()
      )
    ).size > 1 ||

    new Set(
      emails.map(
        value =>
          text(value).toLowerCase()
      )
    ).size > 1 ||

    (ids.length && emails.length)
  ) {
    throw new Error(
      "Invalid member selector."
    );
  }

  const action = text(
    input.action || "auto"
  ).toLowerCase();

  if (
    ![
      "auto",
      "sync",
      "open",
      "suspend",
    ].includes(action)
  ) {
    throw new Error(
      "Invalid synchronization action."
    );
  }

  return {
    id:
      text(ids[0]),

    email:
      text(emails[0]).toLowerCase(),

    action,

    dryRun:
      req.method === "GET" ||

      [
        true,
        "true",
        "1",
        1,
      ].includes(
        input.dry_run ??
        input.dryRun
      ),
  };
}

// ============================================================
// FIND VERIFIED MEMBER RECORD
// ============================================================

async function findMember(
  client,
  id,
  email
) {
  let query = client
    .from("signups")
    .select("*");

  query = id
    ? query.eq("id", id)
    : query.ilike("email", email);

  const {
    data,
    error,
  } = await query.limit(2);

  if (error) {
    throw new Error(
      "Member lookup failed."
    );
  }

  if (
    !Array.isArray(data) ||
    data.length !== 1
  ) {
    return null;
  }

  return data[0];
}

// ============================================================
// CONCURRENT UPDATE PROTECTION
// ============================================================

async function compareAndSave(
  client,
  before,
  patch
) {
  let query = client
    .from("signups")
    .update(patch)
    .eq("id", before.id);

  // Compare the current saved membership and Access state
  // before updating the record.

  const compareFields = [
    "updated_at",
    "access_member_status",
    "access_member_identifier",
    "access_sync_error",
    "status",
    "membership_status",
    "payment_status",
  ];

  for (const key of compareFields) {
    query = before[key] == null

      ? query.is(
          key,
          null
        )

      : query.eq(
          key,
          before[key]
        );
  }

  const {
    data,
    error,
  } = await query
    .select("*")
    .maybeSingle();

  if (error) {
    throw new Error(
      "Member status could not be saved."
    );
  }

  return data || null;
}

// ============================================================
// VERIFY CURRENT MEMBER STATE
// ============================================================

function sameMemberState(
  member,
  context
) {
  return (

    member.id ===
      context?.member?.id &&

    [
      "status",
      "membership_status",
      "payment_status",
      "access_member_status",
    ].every(
      key =>
        status(member[key]) ===
        status(context.member[key])
    ) &&

    text(member.access_member_identifier) ===
      text(context.member.access_member_identifier)

  );
}

// ============================================================
// SAFE PROVIDER ERROR CODES
// ============================================================

function safeErrorCode(value) {
  const code = text(value);

  return /^ACCESS_[A-Z0-9_]{1,80}$/.test(code)

    ? code

    : "ACCESS_AMT_SYNC_FAILED";
}

// ============================================================
// MEMBER SYNCHRONIZATION HANDLER
// ============================================================

export function createAccessSyncHandler({

  authenticateMember =
    getAuthenticatedMember,

  authenticateOperator =
    authenticateAdmin,

  rateLimit =
    adminRateLimit,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  verifyState =
    getVerifiedAccessMemberState,

  synchronize =
    safeSyncMemberAccessState,

  validateConfiguration =
    validateAccessAmtConfiguration,

  now = () =>
    new Date().toISOString(),

} = {}) {

  return async function handler(
    req,
    res
  ) {

    // --------------------------------------------------------
    // RESPONSE SECURITY HEADERS
    // --------------------------------------------------------

    const headers = {
      "Content-Type":
        "application/json; charset=utf-8",

      "Cache-Control":
        "private, no-store",

      "Vary":
        "Cookie, Authorization",

      "X-Content-Type-Options":
        "nosniff",
    };

    for (
      const [key, value] of Object.entries(headers)
    ) {
      res.setHeader(
        key,
        value
      );
    }

    // --------------------------------------------------------
    // REQUEST METHOD VALIDATION
    // --------------------------------------------------------

    if (
      !["GET", "POST"].includes(req.method)
    ) {

      res.setHeader(
        "Allow",
        "GET, POST"
      );

      return reply(
        res,
        405,

        "METHOD_NOT_ALLOWED",

        "Use GET to preview or POST to synchronize."
      );
    }

    // --------------------------------------------------------
    // VALIDATE REQUEST INPUT
    // --------------------------------------------------------

    let input;

    try {
      input = readInput(req);

    } catch {

      return reply(
        res,
        400,

        "ACCESS_SYNC_INPUT_INVALID",

        "Invalid synchronization request."
      );
    }

    try {

      // ------------------------------------------------------
      // RATE LIMIT
      // ------------------------------------------------------

      if (
        rateLimit(req, res)?.allowed === false
      ) {
        return reply(
          res,
          429,

          "ACCESS_SYNC_RATE_LIMITED",

          "Please try again shortly."
        );
      }

      // ------------------------------------------------------
      // AUTHENTICATE MEMBER OR ADMINISTRATOR
      // ------------------------------------------------------

      let memberId = input.id;

      if (
        memberId ||
        input.email
      ) {

        // Targeted member management requires verified
        // administrator permissions.

        const admin =
          await authenticateOperator(
            req,
            {
              requiredPermissions: [
                ADMIN_PERMISSIONS.MANAGE_MEMBERS,
              ],
            }
          );

        if (
          admin?.permissions?.[
            ADMIN_PERMISSIONS.MANAGE_MEMBERS
          ] !== true
        ) {

          return reply(
            res,
            403,

            "ADMIN_PERMISSION_REQUIRED",

            "Member management permission is required."
          );
        }

      } else {

        // Members may synchronize their own verified account.

        const context =
          await authenticateMember(req);

        if (
          !context?.member?.id ||

          context.entitlements?.canAccessPortal !== true
        ) {

          return reply(
            res,
            403,

            "MEMBER_ACCESS_REQUIRED",

            "A verified Card Leo membership is required."
          );
        }

        memberId =
          context.member.id;
      }

      // ------------------------------------------------------
      // LOAD SUPABASE MEMBER
      // ------------------------------------------------------

      const client =
        await getClient();

      const member =
        await findMember(
          client,
          memberId,
          input.email
        );

      if (!member) {
        return reply(
          res,
          404,

          "ACCESS_MEMBER_NOT_FOUND",

          "Member not found."
        );
      }

      // ------------------------------------------------------
      // VERIFY REGULAR OR FOUNDER MEMBERSHIP
      // ------------------------------------------------------

      const verified =
        await verifyState({
          id: member.id,
        });

      if (

        !sameMemberState(
          member,
          verified
        ) ||

        ![
          OPEN_STATUS,
          SUSPEND_STATUS,
        ].includes(
          verified.desiredStatus
        )

      ) {

        return reply(
          res,
          409,

          "MEMBER_SNAPSHOT_CHANGED",

          "Membership changed. Refresh and try again."
        );
      }

      // ------------------------------------------------------
      // VERIFIED DESIRED ACCESS STATUS
      // ------------------------------------------------------

      const desired =
        verified.desiredStatus;

      if (

        (
          input.action === "open" &&
          desired !== OPEN_STATUS
        ) ||

        (
          input.action === "suspend" &&
          desired !== SUSPEND_STATUS
        )

      ) {

        return reply(
          res,
          403,

          "ACCESS_STATUS_NOT_ELIGIBLE",

          "The requested status does not match verified membership eligibility."
        );
      }

      // ------------------------------------------------------
      // VALIDATE ACCESS AMT CONFIGURATION
      // ------------------------------------------------------

      const config =
        validateConfiguration();

      const identifier =
        buildMemberCustomerIdentifier(
          verified.member
        );

      const preview = {

        member:
          safeMember(member),

        desired_access_status:
          desired,

        access: {

          member_customer_identifier:
            identifier,

          member_status:
            status(
              member.access_member_status
            ),

          perks_ready:
            member.access_perks_ready === true,

        },

        configuration: {

          valid:
            config.valid === true,

          enabled:
            config.enabled === true,

          environment:
            config.environment,

          missing:
            Array.isArray(config.missing)
              ? config.missing
              : [],

        },

      };

      // ------------------------------------------------------
      // DRY RUN
      // ------------------------------------------------------

      if (input.dryRun) {

        return reply(
          res,
          200,

          "ACCESS_SYNC_PREVIEW",

          "Synchronization preview.",

          {
            ...preview,

            dry_run: true,
          }
        );
      }

      // ------------------------------------------------------
      // CHECK ACCESS AMT TOKEN AND ENDPOINT
      // ------------------------------------------------------

      if (
        !config.valid ||
        !config.enabled
      ) {

        return reply(
          res,
          503,

          "ACCESS_AMT_CONFIGURATION_INVALID",

          "Verify the Access AMT token, endpoint and enabled setting.",

          preview
        );
      }

      // ------------------------------------------------------
      // CHECK PREVIOUS PENDING SYNCHRONIZATION
      // ------------------------------------------------------

      if (

        [
          IN_PROGRESS,
          PENDING,
        ].includes(
          text(member.access_sync_error)
        ) ||

        status(
          member.access_member_status
        ) === "SYNC_PENDING"

      ) {

        return reply(
          res,
          409,

          "ACCESS_SYNC_PENDING_REVIEW",

          "A prior synchronization requires provider confirmation before retrying.",

          preview
        );
      }

      // ------------------------------------------------------
      // PREVENT DUPLICATE SUCCESSFUL SYNCHRONIZATION
      // ------------------------------------------------------

      if (

        status(
          member.access_member_status
        ) === desired &&

        member.access_perks_ready ===
          (desired === OPEN_STATUS) &&

        member.access_synced_at &&

        !member.access_sync_error &&

        text(
          member.access_member_identifier
        ) === identifier

      ) {

        return reply(
          res,
          200,

          "ACCESS_ALREADY_SYNCED",

          "Member is already synchronized.",

          preview
        );
      }

      // ------------------------------------------------------
      // SECURE SYNCHRONIZATION LOCK
      // ------------------------------------------------------

      const locked =
        await compareAndSave(
          client,

          member,

          {
            access_sync_error:
              IN_PROGRESS,

            updated_at:
              now(),
          }
        );

      if (!locked) {

        return reply(
          res,
          409,

          "ACCESS_SYNC_CONFLICT",

          "Member changed. Refresh before retrying."
        );
      }

      // ------------------------------------------------------
      // SEND VERIFIED MEMBER TO ACCESS AMT
      // ------------------------------------------------------

      const result =
        await synchronize(
          {
            id: locked.id,
          },

          {
            timeoutMs: 20000,
          }
        );

      // ------------------------------------------------------
      // VERIFY PROVIDER SUCCESS SNAPSHOT
      // ------------------------------------------------------

      const snapshot =
        result?.snapshot || {};

      const confirmed = (

        result?.success === true &&

        result?.pending !== true &&

        status(
          snapshot.access_member_status
        ) === desired &&

        text(
          snapshot.access_member_identifier
        ) === identifier &&

        Boolean(
          snapshot.access_synced_at
        )

      );

      // ------------------------------------------------------
      // VERIFY MEMBERSHIP AGAIN BEFORE SAVING
      // ------------------------------------------------------

      const latest =
        await verifyState({
          id: locked.id,
        });

      if (

        !sameMemberState(
          locked,
          latest
        ) ||

        latest.desiredStatus !== desired

      ) {

        return reply(
          res,
          409,

          "ACCESS_SYNC_REVIEW_REQUIRED",

          "Membership changed while synchronization was running. Provider reconciliation is required."
        );
      }

      // ------------------------------------------------------
      // PROVIDER PENDING OR FAILED STATUS
      // ------------------------------------------------------

      const pending =
        result?.pending === true;

      const failureCode = pending

        ? PENDING

        : safeErrorCode(
            result?.error?.code
          );

      const failedStatus =

        status(
          locked.access_member_status
        ) === SUSPEND_STATUS

          ? SUSPEND_STATUS

          : pending

            ? "sync_pending"

            : "sync_failed";

      // ------------------------------------------------------
      // BUILD SUPABASE STATUS UPDATE
      // ------------------------------------------------------

      const patch = confirmed

        ? {

            access_member_identifier:
              identifier,

            access_member_status:
              desired,

            access_perks_ready:
              desired === OPEN_STATUS,

            access_synced_at:
              snapshot.access_synced_at,

            access_suspended_at:

              desired === SUSPEND_STATUS

                ? snapshot.access_synced_at

                : null,

            access_sync_error:
              null,

            updated_at:
              now(),

          }

        : {

            access_member_status:
              failedStatus,

            access_perks_ready:
              false,

            access_sync_error:
              failureCode,

            updated_at:
              now(),

          };

      // ------------------------------------------------------
      // SAVE CONFIRMED OR FAILED SYNCHRONIZATION
      // ------------------------------------------------------

      const saved =
        await compareAndSave(
          client,
          locked,
          patch
        );

      if (!saved) {

        return reply(
          res,
          409,

          "ACCESS_SYNC_REVIEW_REQUIRED",

          "Provider result could not be saved because the member changed."
        );
      }

      // ------------------------------------------------------
      // BUILD SAFE SYNCHRONIZATION RESPONSE
      // ------------------------------------------------------

      const details = {

        member:
          safeMember(saved),

        desired_access_status:
          desired,

        access: {

          synced:
            confirmed,

          pending,

          member_status:
            text(
              saved.access_member_status
            ),

          member_customer_identifier:
            text(
              saved.access_member_identifier
            ),

          perks_ready:
            saved.access_perks_ready === true,

        },

      };

      // ------------------------------------------------------
      // SUCCESSFUL ACCESS SYNCHRONIZATION
      // ------------------------------------------------------

      if (confirmed) {

        return reply(
          res,
          200,

          "ACCESS_SYNC_COMPLETE",

          "Access member synchronization completed.",

          details
        );
      }

      // ------------------------------------------------------
      // PENDING ACCESS CONFIRMATION
      // ------------------------------------------------------

      if (pending) {

        return reply(
          res,
          202,

          PENDING,

          "Access accepted the import. Provider confirmation is pending.",

          details
        );
      }

      // ------------------------------------------------------
      // PROVIDER SYNCHRONIZATION FAILURE
      // ------------------------------------------------------

      return reply(
        res,
        502,

        failureCode,

        "Access could not synchronize the member. Review the server configuration and provider status.",

        details
      );

    } catch (error) {

      // ------------------------------------------------------
      // AUTHENTICATION ERROR
      // ------------------------------------------------------

      if (error?.status === 401) {

        return reply(
          res,
          401,

          "AUTHENTICATION_REQUIRED",

          "Please sign in."
        );
      }

      // ------------------------------------------------------
      // ACCESS FORBIDDEN
      // ------------------------------------------------------

      if (error?.status === 403) {

        return reply(
          res,
          403,

          "ACCESS_SYNC_FORBIDDEN",

          "You are not authorized to synchronize this member."
        );
      }

      // ------------------------------------------------------
      // UNEXPECTED SYNCHRONIZATION ERROR
      // ------------------------------------------------------

      return reply(
        res,
        503,

        "ACCESS_SYNC_UNAVAILABLE",

        "Unable to complete synchronization right now."
      );
    }
  };
}

// ============================================================
// DEFAULT HANDLER
// ============================================================

export default createAccessSyncHandler();