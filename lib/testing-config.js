// lib/testing-config.js

// ============================================================
// CARD LEO REWARDS
// FILE 113 — TESTING ENVIRONMENT CONFIGURATION
// ============================================================
//
// Server-side only.
//
// Includes:
// - Testing environment validation
// - Dedicated Supabase project verification
// - Stripe test-mode validation
// - External provider isolation
// - Testing database configuration
// - Secure staging database connection
//
// Requires:
// supabase/migrations/009_testing_system.sql
//
// ============================================================

import {
  createClient,
} from "@supabase/supabase-js";

// ============================================================
// CONSTANTS
// ============================================================

const PROJECT_REF =
  /^[a-z0-9]{20}$/;

const TEST_STRIPE_KEY =
  /^(?:sk|rk)_test_[A-Za-z0-9_]+$/;

const LIVE_HOSTS = new Set([
  "cardleorewards.com",
  "www.cardleorewards.com",
]);

// ============================================================
// NORMALIZE STRING
// ============================================================

function text(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

// ============================================================
// TESTING CONFIGURATION ERROR
// ============================================================

export class TestingConfigurationError extends Error {
  constructor(code, message) {
    super(message);

    this.name =
      "TestingConfigurationError";

    this.code = code;

    this.status = 503;
  }
}

// ============================================================
// THROW CONFIGURATION ERROR
// ============================================================

function fail(code, message) {
  throw new TestingConfigurationError(
    code,
    message
  );
}

// ============================================================
// VALIDATE HTTPS ORIGIN
// ============================================================

function httpsOrigin(value) {
  try {
    const url = new URL(
      text(value)
    );

    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    ) {
      return url.origin;
    }
  } catch {
    // Invalid URL.
  }

  return "";
}

// ============================================================
// GET TESTING CONFIGURATION
// ============================================================

export function getTestingConfiguration(
  env = process.env
) {
  // ==========================================================
  // 1. VERIFY TESTING ENABLED
  // ==========================================================

  if (
    text(
      env.CARDLEO_TESTING_ENABLED
    ) !== "true"
  ) {
    fail(
      "TESTING_DISABLED",
      "The interactive Testing Center is disabled."
    );
  }

  // ==========================================================
  // 2. VERIFY TESTING PROJECT REFERENCE
  // ==========================================================

  const projectReference = text(
    env.CARDLEO_TEST_SUPABASE_PROJECT_REF
  );

  const productionReference = text(
    env.CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF
  );

  if (
    !PROJECT_REF.test(
      projectReference
    ) ||

    !PROJECT_REF.test(
      productionReference
    ) ||

    projectReference ===
      productionReference
  ) {
    fail(
      "TESTING_PROJECT_INVALID",
      "Configure distinct staging and production Supabase project references."
    );
  }

  // ==========================================================
  // 3. VERIFY SUPABASE DATABASE URL
  // ==========================================================

  const databaseUrl =
    `https://${projectReference}.supabase.co`;

  const databaseUrls = [
    env.SUPABASE_URL,

    env.NEXT_PUBLIC_SUPABASE_URL,

    env.VITE_SUPABASE_URL,
  ]
    .map(text)
    .filter(Boolean);

  if (
    !databaseUrls.length ||

    databaseUrls.some(
      (value) =>
        httpsOrigin(value) !==
        databaseUrl
    )
  ) {
    fail(
      "TESTING_DATABASE_MISMATCH",
      "All configured Supabase URLs must point to the dedicated staging project."
    );
  }

  // ==========================================================
  // 4. VERIFY SERVER DATABASE CREDENTIAL
  // ==========================================================

  const serviceRoleKey = text(
    env.SUPABASE_SERVICE_ROLE_KEY ||
      env.SUPABASE_SERVICE_KEY
  );

  if (!serviceRoleKey) {
    fail(
      "TESTING_DATABASE_CREDENTIAL_MISSING",
      "Configure the staging server database credential."
    );
  }

  // ==========================================================
  // 5. VERIFY DEDICATED STAGING WEBSITE
  // ==========================================================

  const siteOrigin = httpsOrigin(
    env.CARDLEO_TEST_SITE_URL
  );

  const siteUrls = [
    env.CARDLEO_SITE_URL,

    env.APP_BASE_URL,

    env.SITE_URL,

    env.APP_URL,

    env.NEXT_PUBLIC_SITE_URL,

    env.NEXT_PUBLIC_APP_URL,

    env.VITE_SITE_URL,

    env.URL,
  ]
    .map(text)
    .filter(Boolean);

  if (
    !siteOrigin ||

    LIVE_HOSTS.has(
      new URL(siteOrigin).hostname
    ) ||

    !siteUrls.length ||

    siteUrls.some(
      (value) =>
        httpsOrigin(value) !==
        siteOrigin
    )
  ) {
    fail(
      "TESTING_SITE_MISMATCH",
      "Configure a dedicated HTTPS staging site and matching application URLs."
    );
  }

  // ==========================================================
  // 6. VERIFY STRIPE TEST MODE
  // ==========================================================

  const stripeKey = text(
    env.STRIPE_SECRET_KEY
  );

  if (
    stripeKey &&

    !TEST_STRIPE_KEY.test(
      stripeKey
    )
  ) {
    fail(
      "TESTING_STRIPE_MODE_INVALID",
      "Only Stripe test-mode credentials are permitted for testing."
    );
  }

  // ==========================================================
  // 7. VERIFY EXTERNAL PROVIDER ISOLATION
  // ==========================================================
  //
  // Synthetic member scenarios must not issue external
  // enrollments, fund cards, or send messages.
  //
  // Provider integration tests use a separate setup.
  //
  // ==========================================================

  const providerCredentials = [
    "ACCESS_AMT_API_TOKEN",

    "ACCESS_OFFERS_API_TOKEN",

    "ACCESS_API_TOKEN",

    "ACCESS_TRAVEL_API_KEY",

    "ACCESS_SSO_SECRET",

    "ACCESS_DEALS_SSO_URL",

    "ACCESS_SSO_URL",

    "ACCESS_REMOTE_LOGIN_URL",

    "LITHIC_API_KEY",

    "LITHIC_SECRET_KEY",

    "LITHIC_SANDBOX_API_KEY",

    "RESEND_API_KEY",
  ];

  const hasProviderCredentials =
    providerCredentials.some(
      (key) => text(env[key])
    );

  const lithicDisabled = [
    "",
    "false",
  ].includes(
    text(
      env.LITHIC_ENABLED
    ).toLowerCase()
  );

  const accessAmtDisabled = [
    "",
    "false",
  ].includes(
    text(
      env.ACCESS_AMT_ENABLED
    ).toLowerCase()
  );

  if (
    hasProviderCredentials ||

    !lithicDisabled ||

    !accessAmtDisabled
  ) {
    fail(
      "TESTING_EXTERNAL_PROVIDER_CONFIGURED",
      "Remove external enrollment, card and email credentials from the synthetic testing deployment."
    );
  }

  // ==========================================================
  // 8. RETURN VERIFIED CONFIGURATION
  // ==========================================================

  return Object.freeze({
    projectReference,

    databaseUrl,

    siteOrigin,

    stripeMode: "test",
  });
}

// ============================================================
// VERIFY TESTING DATABASE
// ============================================================

export async function requireTestingEnvironment({
  env = process.env,

  createDatabaseClient = createClient,
} = {}) {
  // ==========================================================
  // 1. VALIDATE ENVIRONMENT
  // ==========================================================

  const configuration =
    getTestingConfiguration(env);

  let client;

  let testing;

  let finance;

  try {
    // ========================================================
    // 2. CONNECT TO DEDICATED STAGING SUPABASE
    // ========================================================

    client = createDatabaseClient(
      configuration.databaseUrl,

      text(
        env.SUPABASE_SERVICE_ROLE_KEY ||
          env.SUPABASE_SERVICE_KEY
      ),

      {
        auth: {
          autoRefreshToken: false,

          persistSession: false,
        },
      }
    );

    // ========================================================
    // 3. READ TESTING AND FINANCIAL CONFIGURATION
    // ========================================================

    [
      testing,

      finance,
    ] = await Promise.all([
      client
        .from(
          "clr_testing_configuration"
        )

        .select(
          "id,enabled,project_reference"
        )

        .eq("id", 1)

        .maybeSingle(),

      client
        .from(
          "clr_program_configuration"
        )

        .select(
          "id,expected_stripe_livemode,payouts_enabled"
        )

        .eq("id", 1)

        .maybeSingle(),
    ]);

    if (
      testing.error ||

      finance.error
    ) {
      throw new Error(
        "Configuration lookup failed"
      );
    }
  } catch {
    fail(
      "TESTING_DATABASE_UNAVAILABLE",
      "Unable to verify staging database configuration."
    );
  }

  // ==========================================================
  // 4. VERIFY TESTING DATABASE ENABLED
  // ==========================================================

  if (
    testing.data?.id !== 1 ||

    testing.data.enabled !== true ||

    testing.data.project_reference !==
      configuration.projectReference
  ) {
    fail(
      "TESTING_DATABASE_DISABLED",
      "The staging database testing configuration has not been enabled for this project."
    );
  }

  // ==========================================================
  // 5. VERIFY FINANCIAL OPERATING MODE
  // ==========================================================

  if (
    finance.data?.id !== 1 ||

    finance.data.expected_stripe_livemode !==
      false ||

    finance.data.payouts_enabled !==
      false
  ) {
    fail(
      "TESTING_FINANCE_MODE_INVALID",
      "The staging database must expect Stripe test mode with payouts disabled."
    );
  }

  // ==========================================================
  // 6. RETURN VERIFIED TESTING SERVICES
  // ==========================================================

  return {
    configuration,

    client,
  };
}