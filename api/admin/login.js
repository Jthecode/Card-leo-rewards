// api/admin/login.js
// Card Leo Rewards — File 146
// Administrator authentication and authorization

import { createClient } from "@supabase/supabase-js";

import {
  getSupabaseServerConfig,
} from "../../lib/env.js";

import {
  supabaseAdmin,
} from "../../lib/supabase-admin.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore,
} from "../../lib/responses.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
  logAuthEvent,
} from "../../lib/logger.js";

/* ==========================================================================
   CARD LEO REWARDS
   ADMIN LOGIN API

   ROUTE
   -----
   POST /api/admin/login

   AUTHENTICATION
   --------------
   Uses a dedicated Supabase authentication client.

   DATABASE ACCESS
   ---------------
   Uses the server-side service role client for privileged
   account and administrator lookups.

   AUTHORIZATION
   -------------
   Administrator permissions are determined through:

   - public.admin_roles
   - Existing account role fields
   - ADMIN_EMAILS
   - SUPER_ADMIN_EMAILS
   - CARDLEO_ADMIN_EMAILS
   - CARD_LEO_ADMIN_EMAILS

============================================================================ */

/* ==========================================================================
   CONFIGURATION
============================================================================ */

const ADMIN_DASHBOARD_URL =
  "/admin/dashboard.html";

const ADMIN_LOGIN_URL =
  "/admin/";

const MEMBER_PORTAL_URL =
  "/portal/index.html";

/* ==========================================================================
   NORMALIZATION HELPERS
============================================================================ */

function isObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeString(value) {
  return String(value ?? "").trim();
}

function normalizeLower(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeEmail(value) {
  return normalizeLower(value);
}

function normalizeBoolean(
  value,
  fallback = false
) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  const normalized =
    normalizeLower(value);

  if (
    [
      "true",
      "1",
      "yes",
      "y",
      "on",
    ].includes(normalized)
  ) {
    return true;
  }

  if (
    [
      "false",
      "0",
      "no",
      "n",
      "off",
    ].includes(normalized)
  ) {
    return false;
  }

  return fallback;
}

/* ==========================================================================
   SAFE DATE
============================================================================ */

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date =
    new Date(value);

  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    return null;
  }

  return date.toISOString();
}

/* ==========================================================================
   CLIENT IP
============================================================================ */

function getClientIp(req) {
  const forwardedFor =
    req.headers?.["x-forwarded-for"] ||
    req.headers?.["x-real-ip"] ||
    req.headers?.["cf-connecting-ip"];

  if (
    typeof forwardedFor === "string" &&
    forwardedFor.trim()
  ) {
    return forwardedFor
      .split(",")[0]
      .trim();
  }

  return (
    req.socket?.remoteAddress ||
    null
  );
}

/* ==========================================================================
   REQUEST BODY
============================================================================ */

function getRequestBody(req) {
  if (isObject(req.body)) {
    return req.body;
  }

  if (
    typeof req.body === "string"
  ) {
    try {
      const parsed =
        JSON.parse(req.body);

      return isObject(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  }

  return {};
}

/* ==========================================================================
   OPTIONAL DATABASE SCHEMA ERRORS
============================================================================ */

function isMissingOptionalTableOrColumn(
  error
) {
  const code =
    normalizeString(
      error?.code
    );

  const message =
    normalizeLower(
      error?.message
    );

  const details =
    normalizeLower(
      error?.details
    );

  return (
    code === "42P01" ||
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||

    message.includes(
      "does not exist"
    ) ||

    message.includes(
      "could not find"
    ) ||

    message.includes(
      "schema cache"
    ) ||

    details.includes(
      "does not exist"
    ) ||

    details.includes(
      "could not find"
    ) ||

    details.includes(
      "schema cache"
    )
  );
}

/* ==========================================================================
   CONFIGURED ADMINISTRATOR EMAIL ADDRESSES
============================================================================ */

function parseAdminEmails(value) {
  return normalizeString(value)
    .split(/[,\n;]/)
    .map(normalizeEmail)
    .filter(Boolean);
}

function getConfiguredAdminEmails() {
  return new Set([
    ...parseAdminEmails(
      process.env.ADMIN_EMAILS
    ),

    ...parseAdminEmails(
      process.env.SUPER_ADMIN_EMAILS
    ),

    ...parseAdminEmails(
      process.env.CARDLEO_ADMIN_EMAILS
    ),

    ...parseAdminEmails(
      process.env.CARD_LEO_ADMIN_EMAILS
    ),
  ]);
}

/* ==========================================================================
   SIGNUP LOOKUP

   Uses the privileged server-side database client.
============================================================================ */

async function getSignupByEmail(email) {
  const safeEmail =
    normalizeEmail(email);

  if (!safeEmail) {
    return null;
  }

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from("signups")
      .select("*")
      .ilike(
        "email",
        safeEmail
      )
      .limit(1)
      .maybeSingle();

  if (error) {
    throw error;
  }

  return data || null;
}

/* ==========================================================================
   PROFILE LOOKUP BY AUTH USER ID
============================================================================ */

async function getProfileByUserId(
  userId
) {
  if (!userId) {
    return null;
  }

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from("profiles")
      .select("*")
      .eq(
        "id",
        userId
      )
      .limit(1)
      .maybeSingle();

  if (error) {
    if (
      isMissingOptionalTableOrColumn(
        error
      )
    ) {
      return null;
    }

    throw error;
  }

  return data || null;
}

/* ==========================================================================
   PROFILE LOOKUP BY EMAIL
============================================================================ */

async function getProfileByEmail(
  email
) {
  const safeEmail =
    normalizeEmail(email);

  if (!safeEmail) {
    return null;
  }

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from("profiles")
      .select("*")
      .ilike(
        "email",
        safeEmail
      )
      .limit(1)
      .maybeSingle();

  if (error) {
    if (
      isMissingOptionalTableOrColumn(
        error
      )
    ) {
      return null;
    }

    throw error;
  }

  return data || null;
}

/* ==========================================================================
   ADMINISTRATOR ROLE LOOKUP
============================================================================ */

async function getAdminRole(
  profileId
) {
  if (!profileId) {
    return null;
  }

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from("admin_roles")
      .select("*")
      .eq(
        "profile_id",
        profileId
      )
      .limit(1)
      .maybeSingle();

  if (error) {
    if (
      isMissingOptionalTableOrColumn(
        error
      )
    ) {
      return null;
    }

    throw error;
  }

  return data || null;
}

/* ==========================================================================
   ACCOUNT ROLE DETECTION
============================================================================ */

function getRoleValues(
  ...records
) {
  const roles = [];

  for (const record of records) {
    if (!record) {
      continue;
    }

    [
      record.role,
      record.user_role,
      record.account_role,
      record.portal_role,
      record.admin_role,
    ].forEach(value => {
      const role =
        normalizeLower(value);

      if (role) {
        roles.push(role);
      }
    });
  }

  return roles;
}

/* ==========================================================================
   ADMINISTRATOR ROLE VALIDATION
============================================================================ */

function hasAdminRole(
  signup,
  profile
) {
  const roles =
    getRoleValues(
      signup,
      profile
    );

  if (
    roles.some(role =>
      [
        "admin",
        "administrator",
        "super_admin",
        "superadmin",
        "owner",
      ].includes(role)
    )
  ) {
    return true;
  }

  const flags = [
    signup?.is_admin,
    signup?.admin,
    signup?.is_super_admin,
    signup?.super_admin,

    profile?.is_admin,
    profile?.admin,
    profile?.is_super_admin,
    profile?.super_admin,
  ];

  return flags.some(value =>
    normalizeBoolean(
      value,
      false
    )
  );
}

/* ==========================================================================
   SUPER ADMINISTRATOR VALIDATION
============================================================================ */

function isSuperAdmin(
  signup,
  profile,
  adminRole,
  email
) {
  const roles =
    getRoleValues(
      signup,
      profile
    );

  if (
    roles.some(role =>
      [
        "super_admin",
        "superadmin",
        "owner",
      ].includes(role)
    )
  ) {
    return true;
  }

  if (
    normalizeBoolean(
      signup?.is_super_admin,
      false
    ) ||

    normalizeBoolean(
      profile?.is_super_admin,
      false
    ) ||

    normalizeBoolean(
      adminRole?.is_super_admin,
      false
    )
  ) {
    return true;
  }

  const superAdmins =
    new Set(
      parseAdminEmails(
        process.env.SUPER_ADMIN_EMAILS
      )
    );

  return superAdmins.has(
    normalizeEmail(email)
  );
}

/* ==========================================================================
   ADMINISTRATOR AUTHORIZATION AND PERMISSIONS
============================================================================ */

function buildAdminAuthorization({
  email,
  signup,
  profile,
  adminRole,
}) {
  const configuredAdmins =
    getConfiguredAdminEmails();

  const safeEmail =
    normalizeEmail(email);

  const emailAuthorized =
    configuredAdmins.has(
      safeEmail
    );

  const databaseRoleAuthorized =
    Boolean(
      adminRole &&
      (
        normalizeBoolean(
          adminRole.is_super_admin,
          false
        ) ||

        normalizeBoolean(
          adminRole.can_manage_members,
          false
        ) ||

        normalizeBoolean(
          adminRole.can_manage_support,
          false
        ) ||

        normalizeBoolean(
          adminRole.can_manage_rewards,
          false
        )
      )
    );

  const profileRoleAuthorized =
    hasAdminRole(
      signup,
      profile
    );

  const authorized =
    emailAuthorized ||
    databaseRoleAuthorized ||
    profileRoleAuthorized;

  const superAdmin =
    isSuperAdmin(
      signup,
      profile,
      adminRole,
      safeEmail
    );

  return {
    authorized,

    superAdmin,

    source:
      databaseRoleAuthorized
        ? "admin_roles"
        : profileRoleAuthorized
          ? "account_role"
          : emailAuthorized
            ? "environment"
            : "none",

    permissions: {
      canManageMembers:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_members,
          emailAuthorized
        ),

      canManageSupport:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_support,
          emailAuthorized
        ),

      canManageRewards:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_rewards,
          emailAuthorized
        ),

      canManageCards:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_cards,
          emailAuthorized
        ),

      canManageGrowthPool:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_growth_pool,
          emailAuthorized
        ),

      canManageAccessPerks:
        superAdmin ||
        normalizeBoolean(
          adminRole?.can_manage_access_perks,
          emailAuthorized
        ),
    },
  };
}

/* ==========================================================================
   ADMINISTRATOR DISPLAY NAME
============================================================================ */

function getDisplayName(
  signup,
  profile,
  user
) {
  const direct =
    normalizeString(
      signup?.full_name ||
      profile?.full_name ||
      profile?.display_name ||
      user?.user_metadata?.full_name
    );

  if (direct) {
    return direct;
  }

  const firstName =
    normalizeString(
      signup?.first_name ||
      profile?.first_name ||
      user?.user_metadata?.first_name
    );

  const lastName =
    normalizeString(
      signup?.last_name ||
      profile?.last_name ||
      user?.user_metadata?.last_name
    );

  const joined =
    [
      firstName,
      lastName,
    ]
      .filter(Boolean)
      .join(" ");

  if (joined) {
    return joined;
  }

  return (
    normalizeEmail(
      user?.email
    ) ||
    "Card Leo Administrator"
  );
}

/* ==========================================================================
   ADMINISTRATOR LOGIN HANDLER
============================================================================ */

export default async function handler(
  req,
  res
) {
  setNoStore(res);

  logRequestStart(
    req,

    {
      scope: "admin_login",
    }
  );

  /* ========================================================================
     REQUEST METHOD VALIDATION
  ======================================================================== */

  if (
    req.method !== "POST"
  ) {
    return methodNotAllowed(
      res,

      ["POST"],

      "Method not allowed. Use POST."
    );
  }

  try {
    /* ======================================================================
       REQUEST INPUT
    ====================================================================== */

    const body =
      getRequestBody(req);

    const email =
      normalizeEmail(
        body.email
      );

    const password =
      normalizeString(
        body.password
      );

    /* ======================================================================
       REQUIRED CREDENTIALS
    ====================================================================== */

    if (
      !email ||
      !password
    ) {
      return unauthorized(
        res,

        "Email and password are required."
      );
    }

    /* ======================================================================
       EMAIL FORMAT VALIDATION
    ====================================================================== */

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        email
      )
    ) {
      return unauthorized(
        res,

        "Enter a valid email address."
      );
    }

    /* ======================================================================
       SUPABASE AUTHENTICATION CONFIGURATION

       A dedicated authentication client prevents the user's
       authenticated session from replacing the privileged
       database client's authorization context.
    ====================================================================== */

    const {
      url,
      anonKey,
    } =
      getSupabaseServerConfig();

    if (
      !url ||
      !anonKey
    ) {
      return serverError(
        res,

        "Administrator authentication is not configured."
      );
    }

    /* ======================================================================
       CREATE REQUEST-SCOPED AUTHENTICATION CLIENT

       This client handles administrator email/password sign-in.
       The existing supabaseAdmin client handles server-side
       database lookups.
    ====================================================================== */

    const authClient =
      createClient(
        url,

        anonKey,

        {
          auth: {
            autoRefreshToken: false,

            persistSession: false,

            detectSessionInUrl: false,
          },
        }
      );

    /* ======================================================================
       AUTHENTICATE ADMINISTRATOR WITH SUPABASE
    ====================================================================== */

    const {
      data: signInData,

      error: signInError,
    } =
      await authClient
        .auth
        .signInWithPassword({
          email,

          password,
        });

    /* ======================================================================
       AUTHENTICATION FAILURE
    ====================================================================== */

    if (
      signInError ||
      !signInData?.user ||
      !signInData?.session
    ) {
      logAuthEvent(
        "Admin login failed.",

        {
          email,

          reason:
            signInError?.message ||
            "invalid_credentials",

          ip:
            getClientIp(req),
        }
      );

      return unauthorized(
        res,

        "Invalid email or password."
      );
    }

    /* ======================================================================
       VERIFIED SUPABASE USER AND SESSION
    ====================================================================== */

    const user =
      signInData.user;

    const session =
      signInData.session;

    /* ======================================================================
       LOAD CARD LEO ACCOUNT

       The database lookups use supabaseAdmin through the
       helper functions defined above.
    ====================================================================== */

    const [
      signup,
      profileById,
    ] =
      await Promise.all([
        getSignupByEmail(
          email
        ),

        getProfileByUserId(
          user.id
        ),
      ]);

    /* ======================================================================
       RESOLVE EXISTING PROFILE
    ====================================================================== */

    const profile =
      profileById ||
      (
        await getProfileByEmail(
          email
        )
      );

    /* ======================================================================
       LOAD ADMINISTRATOR ROLE
    ====================================================================== */

    const adminRole =
      profile?.id
        ? await getAdminRole(
            profile.id
          )
        : null;

    /* ======================================================================
       VALIDATE ADMINISTRATOR AUTHORIZATION
    ====================================================================== */

    const authorization =
      buildAdminAuthorization({
        email,

        signup,

        profile,

        adminRole,
      });

    /* ======================================================================
       REJECT UNAUTHORIZED MEMBER ACCOUNTS
    ====================================================================== */

    if (
      !authorization.authorized
    ) {
      /*
       * Revoke the session created by this login attempt.
       */

      try {
        await authClient.auth.signOut({
          scope: "local",
        });
      } catch {
        // Best-effort session revocation.
      }

      logAuthEvent(
        "Admin login denied.",

        {
          email,

          userId:
            user.id,

          reason:
            "not_admin",

          ip:
            getClientIp(req),
        }
      );

      return forbidden(
        res,

        "This Card Leo account is not authorized for administrator access."
      );
    }

    /* ======================================================================
       RESOLVE ADMINISTRATOR DISPLAY NAME
    ====================================================================== */

    const displayName =
      getDisplayName(
        signup,

        profile,

        user
      );

    /* ======================================================================
       BUILD ADMINISTRATOR ACCOUNT RESPONSE
    ====================================================================== */

    const admin = {
      /* --------------------------------------------------------------------
         ACCOUNT IDENTIFIERS
      -------------------------------------------------------------------- */

      id:
        profile?.id ||
        signup?.id ||
        user.id,

      userId:
        user.id,

      signupId:
        signup?.id ||
        null,

      profileId:
        profile?.id ||
        null,

      /* --------------------------------------------------------------------
         ACCOUNT IDENTITY
      -------------------------------------------------------------------- */

      email,

      fullName:
        displayName,

      /* --------------------------------------------------------------------
         ADMINISTRATOR ROLE
      -------------------------------------------------------------------- */

      role:
        authorization.superAdmin
          ? "super_admin"
          : "admin",

      isSuperAdmin:
        authorization.superAdmin,

      authorizationSource:
        authorization.source,

      /* --------------------------------------------------------------------
         PERMISSIONS
      -------------------------------------------------------------------- */

      permissions:
        authorization.permissions,
    };

    /* ======================================================================
       BUILD AUTHENTICATED SESSION RESPONSE

       The browser uses the Supabase access token for calls
       to the protected administrator API routes.
    ====================================================================== */

    const sessionPayload = {
      /* --------------------------------------------------------------------
         ACCESS TOKENS
      -------------------------------------------------------------------- */

      accessToken:
        session.access_token,

      access_token:
        session.access_token,

      /* --------------------------------------------------------------------
         REFRESH TOKENS
      -------------------------------------------------------------------- */

      refreshToken:
        session.refresh_token,

      refresh_token:
        session.refresh_token,

      /* --------------------------------------------------------------------
         TOKEN TYPE
      -------------------------------------------------------------------- */

      tokenType:
        session.token_type ||
        "bearer",

      token_type:
        session.token_type ||
        "bearer",

      /* --------------------------------------------------------------------
         SESSION DURATION
      -------------------------------------------------------------------- */

      expiresIn:
        session.expires_in ||
        null,

      expires_in:
        session.expires_in ||
        null,

      expiresAt:
        session.expires_at ||
        null,

      expires_at:
        session.expires_at ||
        null,
    };

    /* ======================================================================
       ADMINISTRATOR AUTHENTICATION SUCCESS LOG
    ====================================================================== */

    logAuthEvent(
      "Admin login successful.",

      {
        email,

        userId:
          user.id,

        signupId:
          signup?.id ||
          null,

        profileId:
          profile?.id ||
          null,

        role:
          admin.role,

        authorizationSource:
          authorization.source,

        ip:
          getClientIp(req),
      }
    );

    /* ======================================================================
       REQUEST SUCCESS LOG
    ====================================================================== */

    logRequestSuccess(
      req,

      {
        scope:
          "admin_login",

        adminId:
          admin.id,

        adminEmail:
          email,

        role:
          admin.role,

        ip:
          getClientIp(req),
      }
    );

    /* ======================================================================
       FINAL SUCCESS RESPONSE
    ====================================================================== */

    return ok(
      res,

      {
        authenticated:
          true,

        /* ------------------------------------------------------------------
           ADMINISTRATOR
        ------------------------------------------------------------------ */

        admin,

        /* ------------------------------------------------------------------
           AUTHENTICATED USER
        ------------------------------------------------------------------ */

        user: {
          id:
            user.id,

          email:
            normalizeEmail(
              user.email
            ),

          emailConfirmedAt:
            safeDate(
              user.email_confirmed_at
            ),

          lastSignInAt:
            safeDate(
              user.last_sign_in_at
            ),
        },

        /* ------------------------------------------------------------------
           SUPABASE SESSION
        ------------------------------------------------------------------ */

        session:
          sessionPayload,

        /* ------------------------------------------------------------------
           ADMINISTRATOR PERMISSIONS
        ------------------------------------------------------------------ */

        permissions:
          authorization.permissions,

        /* ------------------------------------------------------------------
           NAVIGATION
        ------------------------------------------------------------------ */

        links: {
          dashboard:
            ADMIN_DASHBOARD_URL,

          adminLogin:
            ADMIN_LOGIN_URL,

          memberPortal:
            MEMBER_PORTAL_URL,
        },

        redirectTo:
          ADMIN_DASHBOARD_URL,

        loggedInAt:
          new Date().toISOString(),
      },

      "Administrator login successful."
    );

  } catch (error) {
    /* ======================================================================
       UNEXPECTED SERVER ERROR
    ====================================================================== */

    logRequestError(
      req,

      error,

      {
        scope:
          "admin_login_unexpected",
      }
    );

    console.error(
      "Card Leo admin login error:",

      error
    );

    /* ======================================================================
       SAFE ERROR RESPONSE
    ====================================================================== */

    return serverError(
      res,

      "Unable to sign in to the Card Leo administration portal.",

      process.env.NODE_ENV ===
        "development"

        ? {
            error:
              error?.message ||
              "Unknown error.",

            code:
              error?.code ||
              null,

            details:
              error?.details ||
              null,
          }

        : null
    );
  }
}