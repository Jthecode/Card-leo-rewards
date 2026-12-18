// api/access/sync-member.js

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

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const IN_PROGRESS = "ACCESS_SYNC_IN_PROGRESS";
const PENDING = "ACCESS_AMT_IMPORT_PENDING";

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const status = value =>
  text(value).toUpperCase();

const keyText = value =>
  typeof value === "number"
    ? String(value)
    : text(value);

const nowIso = () =>
  new Date().toISOString();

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

  return res.end(JSON.stringify({
    success:
      httpStatus >= 200 && httpStatus < 300,

    ok:
      httpStatus >= 200 && httpStatus < 300,

    code,
    message,
    ...extra,
  }));
}

// ============================================================
// MEMBER IDENTIFIER
// ============================================================

function savedIdentifier(member) {
  return (
    text(member?.access_member_identifier) ||
    text(member?.member_customer_identifier)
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
      savedIdentifier(member),

    access_member_status:
      text(member.access_member_status),

    access_member_key_available:
      Boolean(keyText(member.access_member_key)),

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
      throw new Error("Invalid body");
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
    throw new Error("Invalid input");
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
    throw new Error("Invalid option");
  }

  const ids = [
    input.id,
    input.member_id,
    input.memberId,
  ]
    .filter(v => v != null)
    .map(text);

  const emails = [
    input.email,
    input.email_address,
    input.emailAddress,
  ]
    .filter(v => v != null)
    .map(v => text(v).toLowerCase());

  if (
    ids.some(v => !UUID.test(v)) ||

    emails.some(
      v => !/^[^\s@%_]+@[^\s@%_]+\.[^\s@%_]+$/.test(v)
    ) ||

    new Set(
      ids.map(v => v.toLowerCase())
    ).size > 1 ||

    new Set(emails).size > 1 ||

    (ids.length && emails.length)
  ) {
    throw new Error("Invalid selector");
  }

  const action = text(
    input.action || "auto"
  ).toLowerCase();

  if (
    !["auto", "sync", "open", "suspend"].includes(action)
  ) {
    throw new Error("Invalid action");
  }

  return {
    id:
      ids[0] || "",

    email:
      emails[0] || "",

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
    throw new Error("Member lookup failed");
  }

  return Array.isArray(data) && data.length === 1
    ? data[0]
    : null;
}

// ============================================================
// VERIFY MEMBERSHIP SNAPSHOT
// ============================================================

function sameMemberState(
  member,
  context
) {
  const other = context?.member;

  if (!other || member.id !== other.id) {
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

  return (
    fields.every(
      key => status(member[key]) === status(other[key])
    ) &&

    savedIdentifier(member) === savedIdentifier(other) &&

    keyText(member.access_member_key) ===
      keyText(other.access_member_key) &&

    (member.access_perks_ready === true) ===
      (other.access_perks_ready === true)
  );
}

// ============================================================
// SAFE CONCURRENT DATABASE UPDATE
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
    query = before[key] == null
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
    throw new Error("Member save failed");
  }

  return data || null;
}

// ============================================================
// SAFE ERROR DIAGNOSTICS
// ============================================================

function safeErrorCode(value) {
  const code = text(value);

  return /^ACCESS_[A-Z0-9_]{1,80}$/.test(code)
    ? code
    : "ACCESS_AMT_SYNC_FAILED";
}

function providerHttpStatus(error) {
  const n = Number(error?.status);

  return Number.isInteger(n) &&
    n >= 400 &&
    n <= 599
    ? n
    : null;
}

// ============================================================
// ACCESS SYNCHRONIZATION HANDLER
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

  now =
    nowIso,

} = {}) {
  return async function handler(req, res) {

    // ========================================================
    // RESPONSE HEADERS
    // ========================================================

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    res.setHeader(
      "X-Content-Type-Options",
      "nosniff"
    );

    // ========================================================
    // REQUEST METHOD
    // ========================================================

    if (!["GET", "POST"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST");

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
      // RATE LIMIT
      // ======================================================

      const limit = await rateLimit(req, res);

      if (limit?.allowed === false) {
        return reply(
          res,
          429,
          "ACCESS_SYNC_RATE_LIMITED",
          "Please try again shortly."
        );
      }

      // ======================================================
      // AUTHENTICATE MEMBER OR ADMIN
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
          context.entitlements?.canAccessPortal !== true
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
      // LOAD CURRENT MEMBER
      // ======================================================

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

      // ======================================================
      // VERIFY MEMBERSHIP ELIGIBILITY
      // ======================================================

      const verified =
        await verifyState({
          id: member.id,
        });

      const desired =
        verified?.desiredStatus;

      if (
        !sameMemberState(member, verified) ||

        ![OPEN_STATUS, SUSPEND_STATUS].includes(desired)
      ) {
        return reply(
          res,
          409,
          "MEMBER_SNAPSHOT_CHANGED",
          "Membership changed. Refresh and try again."
        );
      }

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
          "Requested status does not match verified eligibility."
        );
      }

      // ======================================================
      // PERMANENT ACCESS IDENTIFIER
      // ======================================================

      const identifier =
        buildMemberCustomerIdentifier(
          verified.member
        );

      // ======================================================
      // AMT CONFIGURATION
      // ======================================================

      const config =
        validateConfiguration();

      // ======================================================
      // READ-ONLY PREVIEW
      // ======================================================

      const preview = {
        member:
          safeMember(member),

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
            Boolean(keyText(member.access_member_key)),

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
      // CHECK AMT CONFIGURATION
      // ======================================================

      if (!config.valid || !config.enabled) {
        return reply(
          res,
          503,
          "ACCESS_AMT_CONFIGURATION_INVALID",
          "Verify the Access AMT token, endpoint and enabled setting.",
          preview
        );
      }

      // ======================================================
      // PREVENT DUPLICATE IMPORTS
      // ======================================================

      const savedError =
        status(member.access_sync_error);

      if (
        [
          IN_PROGRESS,
          PENDING,
          "ACCESS_SYNC_REVIEW_REQUIRED",
        ].includes(savedError) ||

        status(member.access_member_status) === "SYNC_PENDING"
      ) {
        return reply(
          res,
          409,
          "ACCESS_SYNC_PENDING_REVIEW",
          "A previous import needs provider reconciliation before another submission.",
          preview
        );
      }

      // ======================================================
      // ALREADY SYNCHRONIZED
      // ======================================================

      if (
        status(member.access_member_status) === desired &&

        member.access_perks_ready ===
          (desired === OPEN_STATUS) &&

        member.access_synced_at &&

        !member.access_sync_error &&

        savedIdentifier(member) === identifier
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
      // LOCK SYNCHRONIZATION
      // ======================================================

      const locked =
        await compareAndSave(
          client,
          member,
          {
            access_member_identifier:
              identifier,

            access_sync_error:
              IN_PROGRESS,

            access_perks_ready:
              false,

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
      // SUBMIT ACCESS AMT REQUEST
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
        result = {
          success: false,
          pending: true,
          error: {
            code: PENDING,
          },
        };
      }

      // ======================================================
      // VERIFY PROVIDER CONFIRMATION
      // ======================================================

      const snapshot =
        result?.snapshot || {};

      const errorCode =
        safeErrorCode(result?.error?.code);

      const httpStatus =
        providerHttpStatus(result?.error);

      const providerConfirmed =
        result?.success === true &&

        result?.pending !== true &&

        status(snapshot.access_member_status) === desired &&

        text(snapshot.access_member_identifier) === identifier &&

        snapshot.access_perks_ready ===
          (desired === OPEN_STATUS) &&

        Number.isFinite(
          Date.parse(snapshot.access_synced_at)
        );

      const providerKey =
        keyText(snapshot.access_member_key);

      // The configured member_key must match the customer identifier.

      const keyConflict =
        providerConfirmed &&
        Boolean(
          providerKey && providerKey !== identifier
        );

      const keyStorageMissing =
        providerConfirmed &&
        Boolean(providerKey) &&
        !Object.hasOwn(locked, "access_member_key");

      const confirmed =
        providerConfirmed &&
        !keyConflict &&
        !keyStorageMissing;

      // ======================================================
      // RECHECK ELIGIBILITY
      // ======================================================

      let latest;

      try {
        latest =
          await verifyState({
            id: locked.id,
          });
      } catch {
        return reply(
          res,
          409,
          "ACCESS_SYNC_REVIEW_REQUIRED",
          "Eligibility could not be rechecked after submission. Provider reconciliation is required."
        );
      }

      if (
        !sameMemberState(locked, latest) ||

        latest.desiredStatus !== desired
      ) {
        return reply(
          res,
          409,
          "ACCESS_SYNC_REVIEW_REQUIRED",
          "Membership changed during synchronization. Provider reconciliation is required."
        );
      }

      // ======================================================
      // HANDLE UNCERTAIN PROVIDER RESULTS
      // ======================================================

      const uncertain =
        result?.pending === true ||

        result?.success === true ||

        keyConflict ||

        keyStorageMissing ||

        [
          "ACCESS_AMT_TIMEOUT",
          "ACCESS_AMT_NETWORK_ERROR",
          "ACCESS_AMT_MEMBER_MISMATCH",
        ].includes(errorCode) ||

        (
          httpStatus !== null &&
          httpStatus >= 500
        );

      const pending =
        !confirmed && uncertain;

      const failureCode =
        pending
          ? PENDING
          : errorCode;

      const timestamp =
        now();

      // ======================================================
      // BUILD DATABASE UPDATE
      // ======================================================

      const patch = confirmed

        ? {
            access_member_identifier:
              identifier,

            ...(providerKey
              ? {
                  access_member_key: providerKey,
                }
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
              timestamp,
          }

        : {
            access_member_status:
              status(locked.access_member_status) === SUSPEND_STATUS
                ? SUSPEND_STATUS
                : pending
                  ? "sync_pending"
                  : "sync_failed",

            access_perks_ready:
              false,

            access_sync_error:
              pending
                ? PENDING
                : httpStatus
                  ? failureCode + " (HTTP " + httpStatus + ")"
                  : failureCode,

            updated_at:
              timestamp,
          };

      // ======================================================
      // SAVE SYNCHRONIZATION RESULT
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
          "Provider result could not be saved. Reconcile the member record before retrying."
        );
      }

      // ======================================================
      // SAFE RESPONSE DETAILS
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
            text(saved.access_member_status),

          member_customer_identifier:
            savedIdentifier(saved),

          perks_ready:
            saved.access_perks_ready === true,

          member_key_available:
            Boolean(keyText(saved.access_member_key)),

          member_key_storage_configured:
            Object.hasOwn(saved, "access_member_key"),
        },

        providerStatus:
          httpStatus,
      };

      // ======================================================
      // SUCCESS
      // ======================================================

      if (confirmed) {
        return reply(
          res,
          200,
          "ACCESS_SYNC_COMPLETE",
          "Access synchronization completed.",
          details
        );
      }

      // ======================================================
      // MEMBER KEY RECONCILIATION
      // ======================================================

      if (keyStorageMissing || keyConflict) {
        return reply(
          res,
          409,

          keyConflict
            ? "ACCESS_MEMBER_KEY_MISMATCH"
            : "ACCESS_MEMBER_KEY_STORAGE_REQUIRED",

          "The provider identity requires reconciliation before retrying.",

          details
        );
      }

      // ======================================================
      // PROVIDER CONFIRMATION PENDING
      // ======================================================

      if (pending) {
        return reply(
          res,
          202,
          PENDING,
          "Access synchronization requires provider confirmation before retrying.",
          details
        );
      }

      // ======================================================
      // SAFE SERVER DIAGNOSTICS
      // ======================================================

      console.warn(
        "ACCESS_SYNC_FAILURE",
        {
          code:
            failureCode,

          environment:
            config.environment,

          providerStatus:
            httpStatus,
        }
      );

      // ======================================================
      // PROVIDER FAILURE
      // ======================================================

      return reply(
        res,
        502,
        failureCode,

        httpStatus
          ? "Access synchronization failed (HTTP " +
            httpStatus +
            "). Verify the AMT configuration."
          : "Access synchronization failed. Review the server configuration.",

        details
      );

    } catch (error) {

      // ======================================================
      // AUTHENTICATION FAILURE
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
      // AUTHORIZATION FAILURE
      // ======================================================

      if (error?.status === 403) {
        return reply(
          res,
          403,
          "ACCESS_SYNC_FORBIDDEN",
          "Synchronization is not authorized."
        );
      }

      // ======================================================
      // GENERAL FAILURE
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
// DEFAULT VERCEL HANDLER
// ============================================================

export default createAccessSyncHandler();