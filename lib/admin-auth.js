/**
 * Card Leo Rewards — File 4: server-side administrator authentication.
 *
 * Browser sends the Supabase access token returned by /api/admin/login:
 * Authorization: Bearer <access_token>
 *
 * Identity is verified with Supabase Auth on every request. Permissions
 * come from admin_roles or explicit server environment configuration.
 * Member cookies, request bodies and user-editable metadata grant no access.
 * Import this module only from server API code.
 */

import { adminRateLimit } from "./rate-limit.js";

export const ADMIN_PERMISSIONS = Object.freeze({
  MANAGE_MEMBERS: "canManageMembers",
  MANAGE_REWARDS: "canManageRewards",
  MANAGE_SUPPORT: "canManageSupport",
  MANAGE_REFERRALS: "canManageReferrals",
  VIEW_AUDIT_LOGS: "canViewAuditLogs",
  MANAGE_SETTINGS: "canManageSettings",
});

const PERMISSION_COLUMNS = Object.freeze({
  canManageMembers: "can_manage_members",
  canManageRewards: "can_manage_rewards",
  canManageSupport: "can_manage_support",
  canManageReferrals: "can_manage_referrals",
  canViewAuditLogs: "can_view_audit_logs",
  canManageSettings: "can_manage_settings",
});

export const ADMIN_PERMISSION_GROUPS = Object.freeze({
  FOUNDERS: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_MEMBERS,
    ADMIN_PERMISSIONS.MANAGE_REWARDS,
  ]),

  FINANCIAL_TESTING: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_REWARDS,
    ADMIN_PERMISSIONS.VIEW_AUDIT_LOGS,
  ]),

  PAYOUTS: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_REWARDS,
    ADMIN_PERMISSIONS.VIEW_AUDIT_LOGS,
  ]),

  REPORTS: Object.freeze([
    ADMIN_PERMISSIONS.VIEW_AUDIT_LOGS,
  ]),
});

const ROLE_COLUMNS = [
  "profile_id",
  "is_super_admin",
  ...Object.values(PERMISSION_COLUMNS),
].join(",");

export class AdminAuthError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "AdminAuthError";
    this.status = status;
    this.code = code;
  }
}

function authUnavailable() {
  return new AdminAuthError(
    503,
    "ADMIN_AUTH_UNAVAILABLE",
    "Unable to verify administrator access right now."
  );
}

function forbidden() {
  return new AdminAuthError(
    403,
    "ADMIN_PERMISSION_REQUIRED",
    "Administrator permission is required for this action."
  );
}

function emailList(value) {
  return new Set(
    (typeof value === "string" ? value : "")
      .split(/[,;\s]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
  );
}

function readBearerToken(req) {
  const headers = req?.headers;

  let value;

  if (headers && typeof headers.get === "function") {
    value = headers.get("authorization");
  } else {
    if (
      headers?.authorization != null &&
      headers?.Authorization != null
    ) {
      value = null;
    } else {
      value =
        headers?.authorization ??
        headers?.Authorization;
    }
  }

  if (Array.isArray(req?.rawHeaders)) {
    let count = 0;

    for (
      let index = 0;
      index < req.rawHeaders.length;
      index += 2
    ) {
      if (
        String(req.rawHeaders[index]).toLowerCase() ===
        "authorization"
      ) {
        count += 1;
      }
    }

    if (count > 1) {
      value = null;
    }
  }

  const match =
    typeof value === "string" && value.length <= 10000
      ? /^Bearer[ \t]+([^\s,]+)$/i.exec(value)
      : null;

  if (!match) {
    throw new AdminAuthError(
      401,
      "ADMIN_LOGIN_REQUIRED",
      "Sign in with your administrator account."
    );
  }

  return match[1];
}

function validateOptions(
  requiredPermissions,
  requireSuperAdmin
) {
  if (
    !Array.isArray(requiredPermissions) ||
    requiredPermissions.some(
      (key) =>
        !Object.hasOwn(PERMISSION_COLUMNS, key)
    ) ||
    typeof requireSuperAdmin !== "boolean"
  ) {
    throw new AdminAuthError(
      500,
      "ADMIN_AUTH_CONFIGURATION_ERROR",
      "Administrator permissions are not configured correctly."
    );
  }
}

async function withDeadline(request, timeoutMs) {
  let timer;

  try {
    return await Promise.race([
      Promise.resolve(request),

      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(authUnavailable()),
          timeoutMs
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dependency injection is for local tests.
 * API routes use the exports at the bottom of this file.
 */
export function createAdminAuth({
  env = process.env,

  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  rateLimit = adminRateLimit,

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "timeoutMs must be an integer between 1 and 30000."
    );
  }

  async function authenticateAdmin(
    req,
    {
      requiredPermissions = [],
      requireSuperAdmin = false,
    } = {}
  ) {
    try {
      validateOptions(
        requiredPermissions,
        requireSuperAdmin
      );

      const token = readBearerToken(req);

      const client = await withDeadline(
        getClient(),
        timeoutMs
      );

      const result = await withDeadline(
        client.auth.getUser(token),
        timeoutMs
      );

      if (result.error) {
        if (
          Number(result.error.status) >= 500 ||
          result.error.name ===
            "AuthRetryableFetchError"
        ) {
          throw authUnavailable();
        }

        throw new AdminAuthError(
          401,
          "ADMIN_LOGIN_REQUIRED",
          "Sign in with your administrator account."
        );
      }

      const user = result.data?.user;

      if (!user?.id) {
        throw new AdminAuthError(
          401,
          "ADMIN_LOGIN_REQUIRED",
          "Sign in with your administrator account."
        );
      }

      if (
        user.is_anonymous === true ||
        user.deleted_at ||
        (
          user.banned_until &&
          !(
            Date.parse(user.banned_until) <=
            Date.now()
          )
        )
      ) {
        throw forbidden();
      }

      if (
        !user.email ||
        !user.email_confirmed_at
      ) {
        throw new AdminAuthError(
          403,
          "ADMIN_EMAIL_NOT_VERIFIED",
          "Verify your administrator email before continuing."
        );
      }

      const email = user.email
        .trim()
        .toLowerCase();

      const superEmail = emailList(
        env.SUPER_ADMIN_EMAILS
      ).has(email);

      const configuredEmail = [
        env.ADMIN_EMAILS,
        env.CARDLEO_ADMIN_EMAILS,
        env.CARD_LEO_ADMIN_EMAILS,
      ].some(
        (value) => emailList(value).has(email)
      );

      let role = null;

      if (!superEmail) {
        const query = client
          .from("admin_roles")
          .select(ROLE_COLUMNS)
          .eq("profile_id", user.id)
          .maybeSingle();

        const roleResult = await withDeadline(
          query.abortSignal(
            AbortSignal.timeout(timeoutMs)
          ),
          timeoutMs
        );

        // An error is not the same as a verified missing role row.
        if (roleResult.error) {
          throw authUnavailable();
        }

        role = roleResult.data;

        if (
          role &&
          role.profile_id !== user.id
        ) {
          throw forbidden();
        }
      }

      const isSuperAdmin =
        superEmail ||
        role?.is_super_admin === true;

      const permissions = Object.freeze(
        Object.fromEntries(
          Object.entries(PERMISSION_COLUMNS).map(
            ([key, column]) => [
              key,
              isSuperAdmin ||
                (
                  role
                    ? role[column] === true
                    : configuredEmail
                ),
            ]
          )
        )
      );

      /*
       * A database role, when present, takes precedence over the
       * general admin email list.
       *
       * Only the explicit super-admin list overrides it.
       */
      if (
        !isSuperAdmin &&
        !Object.values(permissions).some(Boolean)
      ) {
        throw forbidden();
      }

      if (
        requireSuperAdmin &&
        !isSuperAdmin
      ) {
        throw forbidden();
      }

      if (
        !requiredPermissions.every(
          (key) => permissions[key] === true
        )
      ) {
        throw forbidden();
      }

      return Object.freeze({
        id: user.id,
        userId: user.id,
        profileId: role?.profile_id || null,
        email,
        isSuperAdmin,
        permissions,

        authorizationSource: superEmail
          ? "super_admin_email"
          : role
            ? "admin_roles"
            : "admin_email",
      });
    } catch (error) {
      if (error instanceof AdminAuthError) {
        throw error;
      }

      // Do not expose provider errors, access tokens,
      // service keys, or database query details.
      throw authUnavailable();
    }
  }

  async function requireAdmin(
    req,
    res,
    options = {}
  ) {
    if (
      res.headersSent ||
      res.writableEnded
    ) {
      return null;
    }

    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    try {
      if (
        rateLimit(req, res)?.allowed === false
      ) {
        throw new AdminAuthError(
          429,
          "ADMIN_RATE_LIMITED",
          "Too many requests. Please try again shortly."
        );
      }

      return await authenticateAdmin(
        req,
        options
      );
    } catch (error) {
      const failure =
        error instanceof AdminAuthError
          ? error
          : authUnavailable();

      if (
        !res.headersSent &&
        !res.writableEnded
      ) {
        if (failure.status === 401) {
          res.setHeader(
            "WWW-Authenticate",
            "Bearer"
          );
        }

        res.status(failure.status).json({
          ok: false,
          success: false,
          code: failure.code,
          message: failure.message,
        });
      }

      return null;
    }
  }

  return Object.freeze({
    authenticateAdmin,
    requireAdmin,
  });
}

const defaultAuth = createAdminAuth();

export const authenticateAdmin =
  defaultAuth.authenticateAdmin;

export const requireAdmin =
  defaultAuth.requireAdmin;

export default requireAdmin;