// api/access/sync-member.js

// ============================================================
// CARD LEO REWARDS
// FILE 110 — ACCESS AMT MEMBER SYNCHRONIZATION
// ============================================================
//
// GET  /api/access/sync-member
// POST /api/access/sync-member
//
// Includes:
// - Verified member authentication
// - Administrator member management
// - Regular and lifetime founder memberships
// - Access OPEN and SUSPEND status
// - Failed synchronization retries
// - Pending provider confirmation
// - Concurrent request protection
// - Secure Supabase status updates
// - Provider HTTP error diagnostics
// - Confirmed Access member key persistence
// - Stable member identifiers and safe member key availability reporting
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
// CONSTANTS
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const IN_PROGRESS =
  "ACCESS_SYNC_IN_PROGRESS";

const PENDING =
  "ACCESS_AMT_IMPORT_PENDING";

// ============================================================
// GENERAL HELPERS
// ============================================================

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

const status = (value) =>
  text(value).toUpperCase();

function memberKey(value) {
  return typeof value === "number"
    ? text(String(value))
    : text(value);
}

function savedIdentifier(member) {
  return text(
    member.access_member_identifier ||
    member.member_customer_identifier
  );
}

// ============================================================
// JSON RESPONSE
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

    // Report availability without returning the provider member key.
    access_member_key_available:
      Boolean(memberKey(member.access_member_key)),

    access_perks_ready:
      member.access_perks_ready === true,

    access_synced_at:
      member.access_synced_at || null,
  };
}

// ============================================================
// VALIDATE REQUEST INPUT
// ============================================================

function readInput(req) {
  let body = req.body ?? {};

  if (typeof body === "string") {
    if (body.length > 4096) {
      throw new Error("invalid body");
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
    throw new Error("invalid input");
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
      (key) => !allowed.has(key)
    )
  ) {
    throw new Error("invalid option");
  }

  const ids = [
    input.id,
    input.member_id,
    input.memberId,
  ].filter((value) => value != null);

  const emails = [
    input.email,
    input.email_address,
    input.emailAddress,
  ].filter((value) => value != null);

  if (
    ids.some(
      (value) => !UUID.test(text(value))
    ) ||

    emails.some(
      (value) =>
        !/^[^\s@%_]+@[^\s@%_]+\.[^\s@%_]+$/.test(
          text(value)
        )
    ) ||

    new Set(
      ids.map((value) =>
        text(value).toLowerCase()
      )
    ).size > 1 ||

    new Set(
      emails.map((value) =>
        text(value).toLowerCase()
      )
    ).size > 1 ||

    (ids.length && emails.length)
  ) {
    throw new Error(
      "invalid member selector"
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
    throw new Error("invalid action");
  }

  return {
    id: text(ids[0]),

    email:
      text(emails[0]).toLowerCase(),

    action,

    dryRun:
      req.method === "GET" ||
      [true, "true", "1", 1].includes(
        input.dry_run ?? input.dryRun
      ),
  };
}

// ============================================================
// FIND SUPABASE MEMBER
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
      "member lookup failed"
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
// SAFE CONCURRENT DATABASE UPDATE
// ============================================================
//
// Verify the previous member state before saving.
//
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

  const fields = [
    "updated_at",
    "access_member_status",
    "access_member_identifier",
    "access_sync_error",
    "status",
    "membership_status",
    "payment_status",
  ];

  // Optional legacy columns are compared when present in the selected row.
  // A provider key must never be overwritten by a concurrent stale snapshot.
  for (const key of [
    "access_member_key",
    "member_customer_identifier",
    "access_perks_ready",
    "access_synced_at",
    "account_status",
    "approval_status",
  ]) {
    if (Object.hasOwn(before, key)) {
      fields.push(key);
    }
  }

  for (const key of fields) {
    query =
      before[key] == null
        ? query.is(key, null)
        : query.eq(key, before[key]);
  }

  const {
    data,
    error,
  } = await query
    .select("*")
    .maybeSingle();

  if (error) {
    throw new Error(
      "member save failed"
    );
  }

  return data || null;
}

// ============================================================
// VERIFY MEMBERSHIP SNAPSHOT
// ============================================================

function sameMemberState(
  member,
  context
) {
  if (
    member.id !== context?.member?.id
  ) {
    return false;
  }

  const fields = [
    "status",
    "membership_status",
    "payment_status",
    "access_member_status",
    "account_status",
    "approval_status",
  ];

  const sameStatuses = fields.every(
    (key) =>
      status(member[key]) ===
      status(context.member[key])
  );

  const sameIdentifier =
    savedIdentifier(member) ===
    text(context.member.access_member_identifier);

  const sameKey =
    memberKey(member.access_member_key) ===
    memberKey(context.member.access_member_key);

  const sameReadiness =
    (member.access_perks_ready === true) ===
    (context.member.access_perks_ready === true);

  return (
    sameStatuses &&
    sameIdentifier &&
    sameKey &&
    sameReadiness
  );
}

// ============================================================
// SAFE ERROR CODE
// ============================================================

function safeErrorCode(value) {
  const code = text(value);

  return /^ACCESS_[A-Z0-9_]{1,80}$/.test(code)
    ? code
    : "ACCESS_AMT_SYNC_FAILED";
}

// ============================================================
// CREATE ACCESS SYNCHRONIZATION HANDLER
// ============================================================

export function createAccessSyncHandler({
  authenticateMember =
    getAuthenticatedMember,

  authenticateOperator =
    authenticateAdmin,

  rateLimit =
    adminRateLimit,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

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
    // ========================================================
    // RESPONSE HEADERS
    // ========================================================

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
      const [key, value]
      of Object.entries(headers)
    ) {
      res.setHeader(key, value);
    }

    // ========================================================
    // HTTP METHOD VALIDATION
    // ========================================================

    if (
      !["GET", "POST"].includes(
        req.method
      )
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

    // ========================================================
    // VALIDATE INPUT
    // ========================================================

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
      // ======================================================
      // RATE LIMIT PROTECTION
      // ======================================================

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

      // ======================================================
      // AUTHENTICATE ADMIN OR CURRENT MEMBER
      // ======================================================

      let memberId = input.id;

      if (memberId || input.email) {
        const admin =
          await authenticateOperator(req, {
            requiredPermissions: [
              ADMIN_PERMISSIONS.MANAGE_MEMBERS,
            ],
          });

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
        const context =
          await authenticateMember(req);

        if (
          !context?.member?.id ||
          context.entitlements?.canAccessPortal !==
            true
        ) {
          return reply(
            res,
            403,
            "MEMBER_ACCESS_REQUIRED",
            "A verified Card Leo membership is required."
          );
        }

        memberId = context.member.id;
      }

      // ======================================================
      // CONNECT TO SUPABASE
      // ======================================================

      const client = await getClient();

      const member = await findMember(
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

      // ======================================================
      // VERIFY CURRENT MEMBERSHIP
      // ======================================================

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

      // ======================================================
      // DETERMINE ACCESS MEMBER STATUS
      // ======================================================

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

      // ======================================================
      // VALIDATE ACCESS CONFIGURATION
      // ======================================================

      const config =
        validateConfiguration();

      const identifier =
        buildMemberCustomerIdentifier(
          verified.member
        );

      const preview = {
        member: safeMember(member),

        desired_access_status:
          desired,

        access: {
          member_customer_identifier:
            identifier,

          member_status:
            status(member.access_member_status),

          perks_ready:
            member.access_perks_ready === true,

          member_key_available:
            Boolean(memberKey(member.access_member_key)),

          member_key_storage_configured:
            Object.hasOwn(member, "access_member_key"),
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

      // ======================================================
      // DRY RUN AND CONFIGURATION PREVIEW
      // ======================================================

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

      // ======================================================
      // CHECK ACCESS AMT CONFIGURATION
      // ======================================================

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

      // ======================================================
      // PREVENT DUPLICATE PENDING IMPORTS
      // ======================================================

      if (
        [
          IN_PROGRESS,
          PENDING,
        ].includes(
          text(member.access_sync_error)
        ) ||

        status(member.access_member_status) ===
          "SYNC_PENDING"
      ) {
        return reply(
          res,
          409,
          "ACCESS_SYNC_PENDING_REVIEW",
          "A prior synchronization requires provider confirmation before retrying.",
          preview
        );
      }

      // ======================================================
      // ALREADY SYNCHRONIZED MEMBER
      // ======================================================

      if (
        status(member.access_member_status) ===
          desired &&

        member.access_perks_ready ===
          (desired === OPEN_STATUS) &&

        member.access_synced_at &&

        !member.access_sync_error &&

        text(member.access_member_identifier) ===
          identifier
      ) {
        return reply(
          res,
          200,
          "ACCESS_ALREADY_SYNCED",
          "Member is already synchronized.",
          preview
        );
      }

      // ======================================================
      // LOCK MEMBER SYNCHRONIZATION
      // ======================================================

      const locked = await compareAndSave(
        client,
        member,
        {
          // Persist the customer identifier before sending any import so
          // a retry continues to address the same Access member.
          access_member_identifier:
            identifier,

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

      // ======================================================
      // SYNCHRONIZE MEMBER WITH ACCESS AMT
      // ======================================================
      //
      // The shared Access service verifies eligibility
      // again before submitting the provider request.
      //
      // ======================================================

      let result;

      try {
        result = await synchronize(
          {
            id: locked.id,
          },
          {
            timeoutMs: 20000,
          }
        );
      } catch {
        // A thrown transport error may follow a submitted import.
        // Keep the request pending for provider reconciliation.
        result = {
          success: false,
          pending: true,
          snapshot: {},
        };
      }

      const snapshot =
        result?.snapshot || {};

      // ======================================================
      // VERIFY PROVIDER CONFIRMATION
      // ======================================================

      const providerKey = memberKey(
        snapshot.access_member_key
      );

      const existingKey = memberKey(
        locked.access_member_key
      );

      const providerConfirmed =
        result?.success === true &&

        result?.pending !== true &&

        status(
          snapshot.access_member_status
        ) === desired &&

        text(
          snapshot.access_member_identifier
        ) === identifier &&

        snapshot.access_perks_ready ===
          (desired === OPEN_STATUS) &&

        Number.isFinite(
          Date.parse(snapshot.access_synced_at)
        );

      const keyStorageMissing =
        providerConfirmed &&
        Boolean(providerKey) &&
        !Object.hasOwn(locked, "access_member_key");

      const keyConflict =
        providerConfirmed &&
        Boolean(providerKey && existingKey) &&
        providerKey !== existingKey;

      const confirmed =
        providerConfirmed &&
        !keyStorageMissing &&
        !keyConflict;

      // ======================================================
      // RECHECK ELIGIBILITY BEFORE DATABASE UPDATE
      // ======================================================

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

      // ======================================================
      // PROCESS PROVIDER RESPONSE
      // ======================================================

      const errorCode = safeErrorCode(
        result?.error?.code
      );

      const uncertainRequest =
        ["ACCESS_AMT_TIMEOUT", "ACCESS_AMT_NETWORK_ERROR"]
          .includes(errorCode);

      const pending =
        !confirmed &&
        (
          result?.pending === true ||
          result?.success === true ||
          uncertainRequest ||
          keyStorageMissing ||
          keyConflict
        );

      const failureCode =
        pending
          ? PENDING
          : errorCode;

      const providerStatus =
        errorCode === "ACCESS_AMT_REQUEST_FAILED" &&
        Number.isInteger(result?.error?.status) &&
        result.error.status >= 400 &&
        result.error.status <= 599
          ? result.error.status
          : null;

      // Persist only sanitized diagnostic information.
      const savedError = pending
        ? PENDING
        : providerStatus
          ? `${failureCode} (HTTP ${providerStatus})`
          : failureCode;

      const failedStatus =
        status(
          locked.access_member_status
        ) === SUSPEND_STATUS

          ? SUSPEND_STATUS

          : pending
            ? "sync_pending"
            : "sync_failed";

      // ======================================================
      // BUILD SUPABASE UPDATE
      // ======================================================

      const patch = confirmed
        ? {
            access_member_identifier:
              identifier,

            // Save an actual returned provider key only. An omitted key
            // leaves any previously stored key in place.
            ...(providerKey
              ? { access_member_key: providerKey }
              : {}),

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
              savedError,

            updated_at:
              now(),
          };

      // ======================================================
      // SAVE VERIFIED SYNCHRONIZATION RESULT
      // ======================================================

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

      // ======================================================
      // BUILD SYNCHRONIZATION RESPONSE
      // ======================================================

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

          member_key_available:
            Boolean(memberKey(saved.access_member_key)),

          member_key_storage_configured:
            Object.hasOwn(saved, "access_member_key"),
        },
      };

      // ======================================================
      // SUCCESSFUL ACCESS MEMBER SYNCHRONIZATION
      // ======================================================

      if (confirmed) {
        return reply(
          res,
          200,
          "ACCESS_SYNC_COMPLETE",
          "Access member synchronization completed.",
          details
        );
      }

      // ======================================================
      // PROVIDER CONFIRMATION PENDING
      // ======================================================

      if (pending) {
        if (keyStorageMissing) {
          return reply(
            res,
            503,
            "ACCESS_MEMBER_KEY_STORAGE_REQUIRED",
            "Provider confirmation was received, but the member key storage column is unavailable. Reconciliation is required before retrying.",
            details
          );
        }

        if (keyConflict) {
          return reply(
            res,
            409,
            "ACCESS_MEMBER_KEY_MISMATCH",
            "Access returned a different member key. Provider reconciliation is required before retrying.",
            details
          );
        }

        return reply(
          res,
          202,
          PENDING,
          "Access synchronization requires provider confirmation before retrying.",
          details
        );
      }

      // ======================================================
      // FILE 110 — ACCESS AMT ERROR DIAGNOSTICS
      // ======================================================
      //
      // Report the provider HTTP error status.
      // Diagnostic output excludes credentials and
      // provider response contents.
      //
      // ======================================================

      // ======================================================
      // VERCEL RUNTIME DIAGNOSTICS
      // ======================================================

      console.warn(
        "ACCESS_SYNC_FAILURE",
        {
          code:
            failureCode,

          environment:
            config.environment,

          providerStatus,
        }
      );

      // ======================================================
      // PROVIDER HTTP STATUS MESSAGE
      // ======================================================

      const statusMessage =
        providerStatus
          ? ` (HTTP ${providerStatus})`
          : "";

      // ======================================================
      // SYNCHRONIZATION FAILURE RESPONSE
      // ======================================================

      return reply(
        res,
        502,
        failureCode,

        `Access could not synchronize the member${statusMessage}. Review the server configuration and provider status.`,

        {
          ...details,

          providerStatus,
        }
      );
    } catch (error) {
      // ======================================================
      // AUTHENTICATION ERROR
      // ======================================================

      if (error?.status === 401) {
        return reply(
          res,
          401,
          "AUTHENTICATION_REQUIRED",
          "Please sign in."
        );
      }

      // ======================================================
      // AUTHORIZATION ERROR
      // ======================================================

      if (error?.status === 403) {
        return reply(
          res,
          403,
          "ACCESS_SYNC_FORBIDDEN",
          "You are not authorized to synchronize this member."
        );
      }

      // ======================================================
      // GENERAL SYNCHRONIZATION ERROR
      // ======================================================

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
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createAccessSyncHandler();