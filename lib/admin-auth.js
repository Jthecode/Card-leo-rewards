// lib/admin-auth.js

// ============================================================
// CARD LEO REWARDS
// FILE 114 — ADMINISTRATOR AUTHENTICATION
// ============================================================
//
// Server-side only.
//
// Includes:
// - Supabase administrator authentication
// - Administrator role verification
// - Permission groups
// - Super administrator support
// - Financial testing permissions
// - Interactive Testing Center authorization
// - Staging database verification
// - Rate limiting
// - Secure error handling
//
// ============================================================

import {
  adminRateLimit,
} from "./rate-limit.js";

// ============================================================
// ADMINISTRATOR PERMISSIONS
// ============================================================

export const ADMIN_PERMISSIONS = Object.freeze({
  MANAGE_MEMBERS:
    "canManageMembers",

  MANAGE_REWARDS:
    "canManageRewards",

  MANAGE_SUPPORT:
    "canManageSupport",

  MANAGE_REFERRALS:
    "canManageReferrals",

  VIEW_AUDIT_LOGS:
    "canViewAuditLogs",

  MANAGE_SETTINGS:
    "canManageSettings",
});

// ============================================================
// SUPABASE PERMISSION COLUMN MAPPING
// ============================================================

const PERMISSION_COLUMNS = Object.freeze({
  canManageMembers:
    "can_manage_members",

  canManageRewards:
    "can_manage_rewards",

  canManageSupport:
    "can_manage_support",

  canManageReferrals:
    "can_manage_referrals",

  canViewAuditLogs:
    "can_view_audit_logs",

  canManageSettings:
    "can_manage_settings",
});

// ============================================================
// ADMINISTRATOR PERMISSION GROUPS
// ============================================================

export const ADMIN_PERMISSION_GROUPS = Object.freeze({

  FOUNDERS: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_MEMBERS,

    ADMIN_PERMISSIONS.MANAGE_REWARDS,
  ]),

  FINANCIAL_TESTING: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_REWARDS,

    ADMIN_PERMISSIONS.VIEW_AUDIT_LOGS,
  ]),

  // ==========================================================
  // FILE 114 — INTERACTIVE TESTING CENTER
  // ==========================================================

  INTERACTIVE_TESTING: Object.freeze([
    ADMIN_PERMISSIONS.MANAGE_MEMBERS,

    ADMIN_PERMISSIONS.MANAGE_REFERRALS,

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

// ============================================================
// ADMIN ROLE DATABASE COLUMNS
// ============================================================

const ROLE_COLUMNS = [
  "profile_id",

  "is_super_admin",

  ...Object.values(
    PERMISSION_COLUMNS
  ),
].join(",");

// ============================================================
// ADMIN AUTHENTICATION ERROR
// ============================================================

export class AdminAuthError extends Error {
  constructor(
    status,
    code,
    message
  ) {
    super(message);

    this.name = "AdminAuthError";

    this.status = status;

    this.code = code;
  }
}

// ============================================================
// AUTHENTICATION UNAVAILABLE
// ============================================================

function authUnavailable() {
  return new AdminAuthError(
    503,

    "ADMIN_AUTH_UNAVAILABLE",

    "Unable to verify administrator access right now."
  );
}

// ============================================================
// FORBIDDEN ADMINISTRATOR REQUEST
// ============================================================

function forbidden() {
  return new AdminAuthError(
    403,

    "ADMIN_PERMISSION_REQUIRED",

    "Administrator permission is required for this action."
  );
}

// ============================================================
// NORMALIZE CONFIGURED ADMIN EMAILS
// ============================================================

function emailList(value) {
  return new Set(
    (
      typeof value === "string"
        ? value
        : ""
    )

      .split(/[,;\s]+/)

      .map(
        (email) =>
          email.trim().toLowerCase()
      )

      .filter(Boolean)
  );
}

// ============================================================
// READ ADMINISTRATOR BEARER TOKEN
// ============================================================

function readBearerToken(req) {
  const headers = req?.headers;

  let value;

  if (
    headers &&

    typeof headers.get ===
      "function"
  ) {
    value = headers.get(
      "authorization"
    );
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

  // ==========================================================
  // PREVENT DUPLICATE AUTHORIZATION HEADERS
  // ==========================================================

  if (
    Array.isArray(
      req?.rawHeaders
    )
  ) {
    let count = 0;

    for (
      let index = 0;

      index < req.rawHeaders.length;

      index += 2
    ) {
      if (
        String(
          req.rawHeaders[index]
        ).toLowerCase() ===
        "authorization"
      ) {
        count += 1;
      }
    }

    if (count > 1) {
      value = null;
    }
  }

  // ==========================================================
  // VALIDATE BEARER TOKEN FORMAT
  // ==========================================================

  const match =
    typeof value === "string" &&

    value.length <= 10000

      ? /^Bearer[ \t]+([^\s,]+)$/i.exec(
          value
        )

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

// ============================================================
// VALIDATE ADMIN AUTHORIZATION OPTIONS
// ============================================================

function validateOptions(
  requiredPermissions,

  requireSuperAdmin
) {
  if (
    !Array.isArray(
      requiredPermissions
    ) ||

    requiredPermissions.some(
      (key) =>
        !Object.hasOwn(
          PERMISSION_COLUMNS,
          key
        )
    ) ||

    typeof requireSuperAdmin !==
      "boolean"
  ) {
    throw new AdminAuthError(
      500,

      "ADMIN_AUTH_CONFIGURATION_ERROR",

      "Administrator permissions are not configured correctly."
    );
  }
}

// ============================================================
// DATABASE AND AUTHENTICATION TIMEOUT
// ============================================================

async function withDeadline(
  request,

  timeoutMs
) {
  let timer;

  try {
    return await Promise.race([
      Promise.resolve(request),

      new Promise(
        (_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                authUnavailable()
              ),

            timeoutMs
          );
        }
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================
// CREATE ADMINISTRATOR AUTHENTICATION SERVICE
// ============================================================

export function createAdminAuth({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "./supabase-admin.js"
      )
    ).supabaseAdmin,

  rateLimit = adminRateLimit,

  timeoutMs = 8000,
} = {}) {
  // ==========================================================
  // VALIDATE TIMEOUT CONFIGURATION
  // ==========================================================

  if (
    !Number.isInteger(
      timeoutMs
    ) ||

    timeoutMs < 1 ||

    timeoutMs > 30000
  ) {
    throw new TypeError(
      "timeoutMs must be an integer between 1 and 30000."
    );
  }

  // ==========================================================
  // AUTHENTICATE ADMINISTRATOR
  // ==========================================================

  async function authenticateAdmin(
    req,

    {
      requiredPermissions = [],

      requireSuperAdmin = false,
    } = {}
  ) {
    try {
      // ======================================================
      // 1. VALIDATE REQUIRED PERMISSIONS
      // ======================================================

      validateOptions(
        requiredPermissions,
        requireSuperAdmin
      );

      // ======================================================
      // 2. READ ADMINISTRATOR TOKEN
      // ======================================================

      const token =
        readBearerToken(req);

      // ======================================================
      // 3. CONNECT TO SUPABASE
      // ======================================================

      const client =
        await withDeadline(
          getClient(),

          timeoutMs
        );

      // ======================================================
      // 4. VERIFY SUPABASE AUTH USER
      // ======================================================

      const result =
        await withDeadline(
          client.auth.getUser(token),

          timeoutMs
        );

      if (result.error) {
        if (
          Number(
            result.error.status
          ) >= 500 ||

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

      const user =
        result.data?.user;

      if (!user?.id) {
        throw new AdminAuthError(
          401,

          "ADMIN_LOGIN_REQUIRED",

          "Sign in with your administrator account."
        );
      }

      // ======================================================
      // 5. VERIFY ACCOUNT STATUS
      // ======================================================

      if (
        user.is_anonymous === true ||

        user.deleted_at ||

        (
          user.banned_until &&

          !(
            Date.parse(
              user.banned_until
            ) <= Date.now()
          )
        )
      ) {
        throw forbidden();
      }

      // ======================================================
      // 6. REQUIRE CONFIRMED ADMINISTRATOR EMAIL
      // ======================================================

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

      const email =
        user.email
          .trim()
          .toLowerCase();

      // ======================================================
      // 7. CHECK SUPER ADMINISTRATOR CONFIGURATION
      // ======================================================

      const superEmail =
        emailList(
          env.SUPER_ADMIN_EMAILS
        ).has(email);

      // ======================================================
      // 8. CHECK CONFIGURED ADMINISTRATOR EMAILS
      // ======================================================

      const configuredEmail = [
        env.ADMIN_EMAILS,

        env.CARDLEO_ADMIN_EMAILS,

        env.CARD_LEO_ADMIN_EMAILS,
      ].some(
        (value) =>
          emailList(value).has(email)
      );

      // ======================================================
      // 9. RETRIEVE ADMINISTRATOR DATABASE ROLE
      // ======================================================

      let role = null;

      if (!superEmail) {
        const query =
          client
            .from("admin_roles")

            .select(ROLE_COLUMNS)

            .eq(
              "profile_id",

              user.id
            )

            .maybeSingle();

        const roleResult =
          await withDeadline(
            query.abortSignal(
              AbortSignal.timeout(
                timeoutMs
              )
            ),

            timeoutMs
          );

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

      // ======================================================
      // 10. DETERMINE SUPER ADMINISTRATOR
      // ======================================================

      const isSuperAdmin =
        superEmail ||

        role?.is_super_admin === true;

      // ======================================================
      // 11. BUILD VERIFIED PERMISSIONS
      // ======================================================

      const permissions =
        Object.freeze(
          Object.fromEntries(
            Object.entries(
              PERMISSION_COLUMNS
            ).map(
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

      // ======================================================
      // 12. VERIFY ADMINISTRATOR ACCESS
      // ======================================================

      if (
        !isSuperAdmin &&

        !Object.values(
          permissions
        ).some(Boolean)
      ) {
        throw forbidden();
      }

      // ======================================================
      // 13. VERIFY SUPER ADMINISTRATOR REQUIREMENT
      // ======================================================

      if (
        requireSuperAdmin &&

        !isSuperAdmin
      ) {
        throw forbidden();
      }

      // ======================================================
      // 14. VERIFY ALL REQUIRED PERMISSIONS
      // ======================================================

      const hasRequiredPermissions =
        requiredPermissions.every(
          (key) =>
            permissions[key] === true
        );

      if (
        !hasRequiredPermissions
      ) {
        throw forbidden();
      }

      // ======================================================
      // 15. RETURN VERIFIED ADMINISTRATOR
      // ======================================================

      return Object.freeze({
        id: user.id,

        userId: user.id,

        profileId:
          role?.profile_id || null,

        email,

        isSuperAdmin,

        permissions,

        authorizationSource:
          superEmail

            ? "super_admin_email"

            : role

              ? "admin_roles"

              : "admin_email",
      });
    } catch (error) {
      if (
        error instanceof AdminAuthError
      ) {
        throw error;
      }

      throw authUnavailable();
    }
  }

  // ==========================================================
  // REQUIRE ADMINISTRATOR FOR API ROUTES
  // ==========================================================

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

    // ========================================================
    // PRIVATE RESPONSE HEADERS
    // ========================================================

    res.setHeader(
      "Cache-Control",

      "private, no-store"
    );

    res.setHeader(
      "X-Robots-Tag",

      "noindex, nofollow"
    );

    try {
      // ======================================================
      // RATE LIMIT PROTECTION
      // ======================================================

      if (
        rateLimit(
          req,
          res
        )?.allowed === false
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
        if (
          failure.status === 401
        ) {
          res.setHeader(
            "WWW-Authenticate",

            "Bearer"
          );
        }

        res
          .status(
            failure.status
          )

          .json({
            ok: false,

            success: false,

            code:
              failure.code,

            message:
              failure.message,
          });
      }

      return null;
    }
  }

  // ==========================================================
  // RETURN ADMIN AUTHENTICATION SERVICE
  // ==========================================================

  return Object.freeze({
    authenticateAdmin,

    requireAdmin,
  });
}

// ============================================================
// FILE 114 — INTERACTIVE TESTING ADMIN AUTHENTICATION
// ============================================================
//
// Testing routes authenticate administrators against the
// same verified staging database used for test operations.
//
// Requires:
//   File 112 — Testing database
//   File 113 — Testing environment configuration
//
// ============================================================

export function createTestingAdminAuth({
  env = process.env,

  verifyEnvironment = async (
    options
  ) =>
    (
      await import(
        "./testing-config.js"
      )
    ).requireTestingEnvironment(
      options
    ),

  timeoutMs = 8000,
} = {}) {
  return async function authenticateTestingAdmin(
    req
  ) {
    // ========================================================
    // 1. REQUIRE ADMINISTRATOR BEARER TOKEN
    // ========================================================

    readBearerToken(req);

    // ========================================================
    // 2. VERIFY DEDICATED TESTING ENVIRONMENT
    // ========================================================

    const {
      configuration,

      client,
    } = await withDeadline(
      verifyEnvironment({
        env,
      }),

      timeoutMs
    );

    // ========================================================
    // 3. CREATE STAGING ADMIN AUTHENTICATION SERVICE
    // ========================================================

    const auth = createAdminAuth({
      env,

      getClient: async () =>
        client,

      timeoutMs,
    });

    // ========================================================
    // 4. VERIFY INTERACTIVE TESTING PERMISSIONS
    // ========================================================

    const admin =
      await auth.authenticateAdmin(
        req,

        {
          requiredPermissions:
            ADMIN_PERMISSION_GROUPS
              .INTERACTIVE_TESTING,
        }
      );

    // ========================================================
    // 5. RETURN VERIFIED TESTING ADMINISTRATOR
    // ========================================================
    //
    // This context is for server-side use only.
    // API routes must never return the database client.
    //
    // ========================================================

    return Object.freeze({
      admin,

      configuration,

      client,
    });
  };
}

// ============================================================
// INTERACTIVE TESTING AUTHENTICATION EXPORT
// ============================================================

export const authenticateTestingAdmin =
  createTestingAdminAuth();

// ============================================================
// DEFAULT ADMIN AUTHENTICATION SERVICE
// ============================================================

const defaultAuth =
  createAdminAuth();

// ============================================================
// EXISTING ADMINISTRATOR EXPORTS
// ============================================================

export const authenticateAdmin =
  defaultAuth.authenticateAdmin;

export const requireAdmin =
  defaultAuth.requireAdmin;

export default requireAdmin;