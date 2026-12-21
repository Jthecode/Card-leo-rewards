// api/access/sync-member.js
//
// GET  — Read-only enrollment preview.
// POST — Synchronize verified Access membership.
//
// Access confirmation is required before enabling benefits.
// Unknown import outcomes must be reconciled before resubmission.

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
const REVIEW = "ACCESS_SYNC_REVIEW_REQUIRED";

const text = value =>
  typeof value === "string" ? value.trim() : "";

const status = value => text(value).toUpperCase();

const keyText = value => {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }

  return text(value);
};

const nowIso = () => new Date().toISOString();

function reply(res, httpStatus, code, message, extra = {}) {
  res.statusCode = httpStatus;

  return res.end(JSON.stringify({
    success: httpStatus >= 200 && httpStatus < 300,
    ok: httpStatus >= 200 && httpStatus < 300,
    code,
    message,
    ...extra,
  }));
}

function savedIdentifier(member) {
  return (
    text(member?.access_member_identifier) ||
    text(member?.member_customer_identifier)
  );
}

function safeMember(member) {
  return {
    id: member.id,
    status: text(member.status),
    payment_status: text(member.payment_status),
    membership_status: text(member.membership_status),
    access_member_identifier: savedIdentifier(member),
    access_member_status: text(member.access_member_status),
    access_member_key_available:
      Boolean(keyText(member.access_member_key)),
    access_perks_ready:
      member.access_perks_ready === true,
    access_synced_at:
      member.access_synced_at || null,
  };
}

function readInput(req) {
  let body = req.body ?? {};

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > 4096) {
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

  // Reject conflicting values supplied in both locations.
  for (const key of Object.keys(body)) {
    if (
      Object.hasOwn(query, key) &&
      query[key] !== body[key]
    ) {
      throw new Error("Conflicting input");
    }
  }

  const input = { ...query, ...body };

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

  if (Object.keys(input).some(key => !allowed.has(key))) {
    throw new Error("Invalid option");
  }

  const ids = [
    input.id,
    input.member_id,
    input.memberId,
  ].filter(value => value != null).map(text);

  const emails = [
    input.email,
    input.email_address,
    input.emailAddress,
  ].filter(value => value != null)
    .map(value => text(value).toLowerCase());

  if (
    ids.some(value => !UUID.test(value)) ||
    emails.some(value =>
      !/^[^\s@%_]+@[^\s@%_]+\.[^\s@%_]+$/.test(value)
    ) ||
    new Set(ids.map(value => value.toLowerCase())).size > 1 ||
    new Set(emails).size > 1 ||
    (ids.length > 0 && emails.length > 0)
  ) {
    throw new Error("Invalid selector");
  }

  if (
    input.action != null &&
    typeof input.action !== "string"
  ) {
    throw new Error("Invalid action");
  }

  const action = text(input.action || "auto").toLowerCase();

  if (!["auto", "sync", "open", "suspend"].includes(action)) {
    throw new Error("Invalid action");
  }

  if (
    input.dry_run != null &&
    input.dryRun != null &&
    input.dry_run !== input.dryRun
  ) {
    throw new Error("Conflicting dry run");
  }

  const dryRunValue = input.dry_run ?? input.dryRun;

  if (
    dryRunValue != null &&
    ![true, false, "true", "false", "1", "0", 1, 0]
      .includes(dryRunValue)
  ) {
    throw new Error("Invalid dry run");
  }

  return {
    id: ids[0] || "",
    email: emails[0] || "",
    action,
    dryRun:
      req.method === "GET" ||
      [true, "true", "1", 1].includes(dryRunValue),
  };
}

async function findMember(client, id, email) {
  let query = client.from("signups").select("*");

  if (id) {
    query = query.eq("id", id);
  } else if (email) {
    query = query.ilike("email", email);
  } else {
    return null;
  }

  const { data, error } = await query.limit(2);

  if (error) {
    throw new Error("Member lookup failed");
  }

  return Array.isArray(data) && data.length === 1
    ? data[0]
    : null;
}

function sameMemberState(member, context) {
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
    fields.every(key =>
      status(member[key]) === status(other[key])
    ) &&
    savedIdentifier(member) === savedIdentifier(other) &&
    keyText(member.access_member_key) ===
      keyText(other.access_member_key) &&
    (member.access_perks_ready === true) ===
      (other.access_perks_ready === true)
  );
}

async function compareAndSave(client, before, patch) {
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

  const { data, error } = await query
    .select("*")
    .maybeSingle();

  if (error) {
    throw new Error("Member save failed");
  }

  return data || null;
}

function safeErrorCode(value) {
  const code = text(value);

  return /^ACCESS_[A-Z0-9_]{1,80}$/.test(code)
    ? code
    : "ACCESS_AMT_SYNC_FAILED";
}

function providerHttpStatus(error) {
  const n = Number(error?.status);

  return Number.isInteger(n) && n >= 400 && n <= 599
    ? n
    : null;
}

function requiresReconciliation(member) {
  const error = status(member.access_sync_error);

  return (
    error === IN_PROGRESS ||
    error.startsWith(PENDING) ||
    error === REVIEW ||
    status(member.access_member_status) === "SYNC_PENDING"
  );
}

function knownRejection(code, httpStatus) {
  return (
    code === "ACCESS_AMT_REQUEST_FAILED" &&
    [400, 401, 403, 404, 422].includes(httpStatus)
  );
}

function knownPreSubmissionFailure(code) {
  return new Set([
    "ACCESS_AMT_DISABLED",
    "ACCESS_AMT_TOKEN_MISSING",
    "ACCESS_AMT_URL_INVALID",
    "ACCESS_AMT_URL_NOT_ALLOWED",
    "ACCESS_AMT_PAYLOAD_REQUIRED",
    "ACCESS_AMT_MEMBER_PAYLOAD_INVALID",
    "ACCESS_MEMBER_EMAIL_REQUIRED",
    "ACCESS_MEMBER_IDENTIFIER_INVALID",
    "ACCESS_MEMBER_IDENTIFIER_TOO_LONG",
    "ACCESS_MEMBER_STATUS_INVALID",
    "ACCESS_MEMBERSHIP_NOT_ELIGIBLE",
    "ACCESS_ELIGIBILITY_UNAVAILABLE",
    "ACCESS_SIGNUP_ID_REQUIRED",
  ]).has(code);
}

export function createAccessSyncHandler({
  authenticateMember = getAuthenticatedMember,
  authenticateOperator = authenticateAdmin,
  rateLimit = adminRateLimit,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  verifyState = getVerifiedAccessMemberState,
  synchronize = safeSyncMemberAccessState,
  validateConfiguration = validateAccessAmtConfiguration,
  now = nowIso,
} = {}) {
  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Cookie, Authorization");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (!["GET", "POST"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST");

      return reply(
        res, 405, "METHOD_NOT_ALLOWED",
        "Use GET to preview or POST to synchronize."
      );
    }

    let input;

    try {
      input = readInput(req);
    } catch {
      return reply(
        res, 400, "ACCESS_SYNC_INPUT_INVALID",
        "Invalid synchronization request."
      );
    }

    try {
      const limit = await rateLimit(req, res);

      if (res.writableEnded) return;

      if (limit?.allowed === false) {
        return reply(
          res, 429, "ACCESS_SYNC_RATE_LIMITED",
          "Please try again shortly."
        );
      }

      // Selecting another member requires admin authorization.
      let memberId = input.id;

      if (input.id || input.email) {
        const admin = await authenticateOperator(req, {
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
            res, 403, "ADMIN_PERMISSION_REQUIRED",
            "Member management permission is required."
          );
        }
      } else {
        // The existing member authenticator must enforce
        // origin protection for cookie-authenticated POSTs.
        const context = await authenticateMember(req);

        if (
          !context?.member?.id ||
          context.entitlements?.canAccessPortal !== true
        ) {
          return reply(
            res, 403, "MEMBER_ACCESS_REQUIRED",
            "A verified Card Leo account is required."
          );
        }

        memberId = context.member.id;
      }

      const client = await getClient();

      const member = await findMember(
        client,
        memberId,
        input.email
      );

      if (!member) {
        return reply(
          res, 404, "ACCESS_MEMBER_NOT_FOUND",
          "Member not found."
        );
      }

      // Determine OPEN or SUSPEND from verified eligibility.
      const verified = await verifyState({
        id: member.id,
      });

      const desired = verified?.desiredStatus;

      if (
        !sameMemberState(member, verified) ||
        ![OPEN_STATUS, SUSPEND_STATUS].includes(desired)
      ) {
        return reply(
          res, 409, "MEMBER_SNAPSHOT_CHANGED",
          "Membership changed. Refresh and try again."
        );
      }

      if (
        (input.action === "open" && desired !== OPEN_STATUS) ||
        (input.action === "suspend" && desired !== SUSPEND_STATUS)
      ) {
        return reply(
          res, 403, "ACCESS_STATUS_NOT_ELIGIBLE",
          "Requested status does not match verified eligibility."
        );
      }

      const identifier = buildMemberCustomerIdentifier(
        verified.member
      );

      if (!identifier) {
        return reply(
          res, 409, "ACCESS_MEMBER_IDENTIFIER_REQUIRED",
          "A permanent Access member identifier is required."
        );
      }

      const config = validateConfiguration();
      const reviewRequired = requiresReconciliation(member);

      const preview = {
        member: safeMember(member),

        desired_access_status: desired,

        eligibility_reason:
          text(verified.entitlements?.reason) || null,

        access: {
          member_customer_identifier: identifier,
          member_status: status(member.access_member_status),
          perks_ready: member.access_perks_ready === true,
          member_key_available:
            Boolean(keyText(member.access_member_key)),
          member_key_storage_configured:
            Object.hasOwn(member, "access_member_key"),
          reconciliation_required: reviewRequired,
        },

        configuration: {
          valid: config.valid === true,
          enabled: config.enabled === true,
          environment: config.environment,
          missing: Array.isArray(config.missing)
            ? config.missing
            : [],
        },
      };

      // GET never submits an import.
      if (input.dryRun) {
        return reply(
          res, 200, "ACCESS_SYNC_PREVIEW",
          "Synchronization preview.",
          { ...preview, dry_run: true }
        );
      }

      if (!config.valid || !config.enabled) {
        return reply(
          res, 503, "ACCESS_AMT_CONFIGURATION_INVALID",
          "Verify the Access AMT token, endpoint and enabled setting.",
          preview
        );
      }

      if (reviewRequired) {
        return reply(
          res, 409, "ACCESS_SYNC_PENDING_REVIEW",
          "A previous import needs provider reconciliation before resubmission.",
          preview
        );
      }

      const storedKey = keyText(member.access_member_key);

      if (storedKey && storedKey !== identifier) {
        return reply(
          res, 409, "ACCESS_MEMBER_KEY_MISMATCH",
          "The saved Access member key requires reconciliation.",
          preview
        );
      }

      if (
        status(member.access_member_status) === desired &&
        member.access_perks_ready === (desired === OPEN_STATUS) &&
        Number.isFinite(Date.parse(member.access_synced_at)) &&
        !member.access_sync_error &&
        savedIdentifier(member) === identifier
      ) {
        return reply(
          res, 200, "ACCESS_ALREADY_SYNCED",
          "Member is already synchronized.",
          preview
        );
      }

      // Acquire a conditional lock before calling Access.
      const locked = await compareAndSave(client, member, {
        access_member_identifier: identifier,
        access_sync_error: IN_PROGRESS,
        access_perks_ready: false,
        updated_at: now(),
      });

      if (!locked) {
        return reply(
          res, 409, "ACCESS_SYNC_CONFLICT",
          "Member changed. Refresh before retrying."
        );
      }

      let result;

      try {
        result = await synchronize(
          { id: locked.id },
          { timeoutMs: 20000 }
        );
      } catch {
        // The provider may have received the request.
        result = {
          success: false,
          pending: true,
          error: {
            code: PENDING,
            status: 504,
          },
        };
      }

      const snapshot = result?.snapshot || {};
      const errorCode = safeErrorCode(result?.error?.code);
      const httpStatus = providerHttpStatus(result?.error);
      const providerKey = keyText(snapshot.access_member_key);

      const providerConfirmed =
        result?.success === true &&
        result?.pending !== true &&
        status(snapshot.access_member_status) === desired &&
        text(snapshot.access_member_identifier) === identifier &&
        snapshot.access_perks_ready ===
          (desired === OPEN_STATUS) &&
        Number.isFinite(Date.parse(snapshot.access_synced_at));

      const keyConflict =
        providerConfirmed &&
        Boolean(providerKey && providerKey !== identifier);

      const keyStorageMissing =
        providerConfirmed &&
        Boolean(providerKey) &&
        !Object.hasOwn(locked, "access_member_key");

      // Recheck eligibility after the provider request.
      let latest;

      try {
        latest = await verifyState({ id: locked.id });
      } catch {
        return reply(
          res, 409, REVIEW,
          "Eligibility could not be rechecked. Provider reconciliation is required."
        );
      }

      if (
        !sameMemberState(locked, latest) ||
        latest.desiredStatus !== desired
      ) {
        return reply(
          res, 409, REVIEW,
          "Membership changed during synchronization. Provider reconciliation is required."
        );
      }

      const confirmed =
        providerConfirmed &&
        !keyConflict &&
        !keyStorageMissing;

      const safelyRejected =
        result?.pending !== true &&
        result?.success !== true &&
        (
          knownRejection(errorCode, httpStatus) ||
          knownPreSubmissionFailure(errorCode)
        );

      // Unknown outcomes must never be automatically resubmitted.
      const pending = !confirmed && !safelyRejected;

      let failureCode = errorCode;

      if (keyConflict) {
        failureCode = "ACCESS_MEMBER_KEY_MISMATCH";
      } else if (keyStorageMissing) {
        failureCode = "ACCESS_MEMBER_KEY_STORAGE_REQUIRED";
      } else if (pending) {
        failureCode = PENDING;
      }

      const timestamp = now();

      let patch;

      if (confirmed) {
        patch = {
          access_member_identifier: identifier,

          ...(providerKey
            ? { access_member_key: providerKey }
            : {}),

          access_member_status: desired,
          access_perks_ready: desired === OPEN_STATUS,
          access_synced_at: snapshot.access_synced_at,

          ...(Object.hasOwn(locked, "access_suspended_at")
            ? {
                access_suspended_at:
                  desired === SUSPEND_STATUS
                    ? snapshot.access_synced_at
                    : null,
              }
            : {}),

          access_sync_error: null,
          updated_at: timestamp,
        };
      } else {
        patch = {
          access_member_status:
            status(locked.access_member_status) === SUSPEND_STATUS
              ? SUSPEND_STATUS
              : pending
                ? "sync_pending"
                : "sync_failed",

          access_perks_ready: false,

          access_sync_error:
            pending
              ? PENDING
              : httpStatus
                ? `${failureCode} (HTTP ${httpStatus})`
                : failureCode,

          updated_at: timestamp,
        };
      }

      // Save only if the locked record has not changed.
      const saved = await compareAndSave(
        client,
        locked,
        patch
      );

      if (!saved) {
        return reply(
          res, 409, REVIEW,
          "Provider result could not be saved. Reconcile before retrying."
        );
      }

      const details = {
        member: safeMember(saved),
        desired_access_status: desired,

        access: {
          synced: confirmed,
          pending,
          member_status: text(saved.access_member_status),
          member_customer_identifier: savedIdentifier(saved),
          perks_ready: saved.access_perks_ready === true,
          member_key_available:
            Boolean(keyText(saved.access_member_key)),
          member_key_storage_configured:
            Object.hasOwn(saved, "access_member_key"),
        },

        providerStatus: httpStatus,
      };

      if (confirmed) {
        return reply(
          res, 200, "ACCESS_SYNC_COMPLETE",
          "Access synchronization completed.",
          details
        );
      }

      console.warn("ACCESS_SYNC_FAILURE", {
        code: failureCode,
        environment: config.environment,
        providerStatus: httpStatus,
        pending,
      });

      if (keyConflict || keyStorageMissing) {
        return reply(
          res, 409, failureCode,
          "Access member identity requires reconciliation.",
          details
        );
      }

      if (pending) {
        return reply(
          res, 202, PENDING,
          "Access confirmation is pending. Reconcile the previous import before retrying.",
          details
        );
      }

      return reply(
        res, 502, failureCode,

        httpStatus === 401 || httpStatus === 403
          ? "Access rejected authentication. Verify the AMT credential and environment."
          : "Access synchronization failed. Review the server configuration.",

        details
      );

    } catch (error) {
      if (error?.status === 401) {
        return reply(
          res, 401, "AUTHENTICATION_REQUIRED",
          "Please sign in."
        );
      }

      if (error?.status === 403) {
        return reply(
          res, 403, "ACCESS_SYNC_FORBIDDEN",
          "Synchronization is not authorized."
        );
      }

      console.error("ACCESS_SYNC_UNAVAILABLE", {
        code: safeErrorCode(error?.code),
      });

      return reply(
        res, 503, "ACCESS_SYNC_UNAVAILABLE",
        "Unable to complete synchronization right now."
      );
    }
  };
}

export default createAccessSyncHandler();