// api/admin/testing-reset.js

// ============================================================
// CARD LEO REWARDS
// FILE 123 — ADMIN TESTING RESET AND ARCHIVE API
// ============================================================
//
// GET  /api/admin/testing-reset?scenarioId=...
// POST /api/admin/testing-reset
//
// Supported action:
// - archive_scenario
//
// Includes:
// - Scenario archive verification
// - Administrator permission checks
// - Testing history preservation
// - Duplicate request protection
// - Staging environment validation
//
// ============================================================

import {
  authenticateTestingAdmin,
  AdminAuthError,
} from "../../lib/admin-auth.js";

import {
  getTestingConfiguration,
  TestingConfigurationError,
} from "../../lib/testing-config.js";

import {
  TestingMemberError,
} from "../../lib/testing-members.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

// ============================================================
// CONSTANTS
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const SCENARIO_COLUMNS =
  "id,name,status,created_at,simulated_at,archived_at";

const EVENT_COLUMNS =
  "id,actor_auth_user_id,event_type,status,signup_id,input,result";

// ============================================================
// ERROR HELPERS
// ============================================================

function fail(
  status,
  code,
  message
) {
  throw new TestingMemberError(
    status,
    code,
    message
  );
}

function invalid() {
  fail(
    400,

    "TESTING_RESET_INPUT_INVALID",

    "Provide a scenario identifier, request identifier and explicit archive confirmation."
  );
}

function unavailable() {
  fail(
    503,

    "TESTING_RESET_UNAVAILABLE",

    "Unable to confirm archive operation. Retry using the same request identifier."
  );
}

// ============================================================
// VALIDATE ALLOWED FIELDS
// ============================================================

function fields(
  input,
  allowed
) {
  if (
    !input ||

    typeof input !== "object" ||

    Array.isArray(input) ||

    Object.keys(input).some(
      (key) =>
        !allowed.includes(key)
    )
  ) {
    invalid();
  }
}

// ============================================================
// VALIDATE UUID
// ============================================================

function uuid(value) {
  if (
    typeof value !== "string" ||

    !UUID.test(value)
  ) {
    invalid();
  }

  return value.toLowerCase();
}

// ============================================================
// READ AND VALIDATE POST REQUEST
// ============================================================

function readBody(req) {
  const contentType =
    req.headers?.["content-type"];

  // ==========================================================
  // REQUIRE JSON REQUEST
  // ==========================================================

  if (
    typeof contentType !== "string" ||

    !/^application\/json(?:\s*;|$)/i.test(
      contentType
    )
  ) {
    fail(
      415,

      "TESTING_JSON_REQUIRED",

      "Send application/json."
    );
  }

  let body = req.body;

  try {
    // ========================================================
    // HANDLE BUFFER REQUESTS
    // ========================================================

    if (Buffer.isBuffer(body)) {
      body = body.toString("utf8");
    }

    // ========================================================
    // PARSE JSON REQUEST
    // ========================================================

    if (typeof body === "string") {
      if (
        Buffer.byteLength(body) > 4096
      ) {
        invalid();
      }

      body = JSON.parse(body);
    }

    // ========================================================
    // REQUEST SIZE LIMIT
    // ========================================================

    if (
      Buffer.byteLength(
        JSON.stringify(body)
      ) > 4096
    ) {
      invalid();
    }
  } catch {
    invalid();
  }

  // ==========================================================
  // VERIFY SUPPORTED FIELDS
  // ==========================================================

  fields(body, [
    "action",

    "scenarioId",

    "requestId",

    "confirm",
  ]);

  // ==========================================================
  // REQUIRE EXPLICIT ARCHIVE CONFIRMATION
  // ==========================================================

  if (
    body.action !== "archive_scenario" ||

    body.confirm !== true
  ) {
    invalid();
  }

  return {
    scenarioId:
      uuid(body.scenarioId),

    requestId:
      uuid(body.requestId),
  };
}

// ============================================================
// VERIFY STAGING REQUEST ORIGIN
// ============================================================

function checkOrigin(
  req,
  env
) {
  const {
    siteOrigin,
  } = getTestingConfiguration(env);

  const origin =
    req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    (
      origin !== undefined &&

      origin !== siteOrigin
    ) ||

    (
      site !== undefined &&

      ![
        "same-origin",

        "none",
      ].includes(site)
    )
  ) {
    fail(
      403,

      "TESTING_ORIGIN_FORBIDDEN",

      "Use the dedicated staging administrator site."
    );
  }
}

// ============================================================
// FIND ADMINISTRATOR TESTING SCENARIO
// ============================================================

async function scenarioFor(
  client,
  admin,
  id
) {
  const result = await client

    .from("clr_testing_scenarios")

    .select(
      SCENARIO_COLUMNS
    )

    .eq("id", id)

    .eq(
      "created_by_auth_user_id",

      admin.userId
    )

    .maybeSingle();

  // ==========================================================
  // DATABASE ERROR
  // ==========================================================

  if (result.error) {
    unavailable();
  }

  // ==========================================================
  // VERIFY SCENARIO OWNERSHIP
  // ==========================================================

  if (!result.data) {
    fail(
      404,

      "TESTING_SCENARIO_NOT_FOUND",

      "Test scenario not found."
    );
  }

  return result.data;
}

// ============================================================
// RETRIEVE EXISTING ARCHIVE EVENT
// ============================================================

async function eventFor(
  client,
  input
) {
  const result = await client

    .from("clr_testing_events")

    .select(
      EVENT_COLUMNS
    )

    .eq(
      "scenario_id",

      input.scenarioId
    )

    .eq(
      "request_key",

      input.requestId
    )

    .maybeSingle();

  if (result.error) {
    unavailable();
  }

  return result.data;
}

// ============================================================
// VERIFY ARCHIVE EVENT IDENTITY
// ============================================================

function verifyEvent(
  event,
  admin,
  input
) {
  if (
    !event ||

    event.actor_auth_user_id !==
      admin.userId ||

    event.event_type !==
      "archive_scenario" ||

    event.signup_id !== null ||

    event.input?.scenarioId !==
      input.scenarioId
  ) {
    fail(
      409,

      "TESTING_REQUEST_CONFLICT",

      "This request identifier belongs to another testing action."
    );
  }
}

// ============================================================
// CREATE ARCHIVE TESTING EVENT
// ============================================================

async function claimEvent(
  client,
  admin,
  input
) {
  const result = await client

    .from("clr_testing_events")

    .insert({
      scenario_id:
        input.scenarioId,

      actor_auth_user_id:
        admin.userId,

      signup_id:
        null,

      request_key:
        input.requestId,

      event_type:
        "archive_scenario",

      status:
        "running",

      input: {
        scenarioId:
          input.scenarioId,
      },
    })

    .select(
      EVENT_COLUMNS
    )

    .single();

  // ==========================================================
  // RETURN NEW EVENT
  // ==========================================================

  if (
    !result.error &&

    result.data
  ) {
    return result.data;
  }

  // ==========================================================
  // HANDLE EXISTING REQUEST
  // ==========================================================

  if (
    result.error?.code !== "23505"
  ) {
    unavailable();
  }

  const event = await eventFor(
    client,

    input
  );

  // ==========================================================
  // VERIFY EXISTING EVENT
  // ==========================================================

  verifyEvent(
    event,

    admin,

    input
  );

  return event;
}

// ============================================================
// ARCHIVE TESTING SCENARIO
// ============================================================

async function archiveScenario(
  client,
  admin,
  input,
  now
) {
  // ==========================================================
  // 1. VERIFY SCENARIO OWNERSHIP
  // ==========================================================

  let scenario =
    await scenarioFor(
      client,

      admin,

      input.scenarioId
    );

  // ==========================================================
  // 2. CREATE OR RESTORE ARCHIVE EVENT
  // ==========================================================

  const event =
    await claimEvent(
      client,

      admin,

      input
    );

  // ==========================================================
  // 3. HANDLE PREVIOUSLY COMPLETED ARCHIVE
  // ==========================================================

  if (
    event.status === "succeeded"
  ) {
    if (
      scenario.status !== "archived"
    ) {
      unavailable();
    }

    return {
      scenario,

      duplicate:
        true,
    };
  }

  if (
    event.status !== "running"
  ) {
    unavailable();
  }

  // ==========================================================
  // 4. DETERMINE EXISTING SCENARIO STATUS
  // ==========================================================

  let duplicate =
    scenario.status === "archived";

  // ==========================================================
  // 5. ARCHIVE ACTIVE SCENARIO
  // ==========================================================

  if (!duplicate) {
    const result = await client

      .from("clr_testing_scenarios")

      .update({
        status:
          "archived",

        archived_at:
          now(),
      })

      .eq(
        "id",

        input.scenarioId
      )

      .eq(
        "created_by_auth_user_id",

        admin.userId
      )

      .eq(
        "status",

        "active"
      )

      .select(
        SCENARIO_COLUMNS
      )

      .maybeSingle();

    if (result.error) {
      unavailable();
    }

    // Handle concurrent archive operations.

    duplicate =
      !result.data;

    scenario =
      result.data ||

      await scenarioFor(
        client,

        admin,

        input.scenarioId
      );
  }

  // ==========================================================
  // 6. VERIFY DATABASE ARCHIVE CONFIRMATION
  // ==========================================================

  if (
    scenario.status !== "archived" ||

    !scenario.archived_at
  ) {
    unavailable();
  }

  // ==========================================================
  // 7. COMPLETE ARCHIVE AUDIT EVENT
  // ==========================================================

  const completed = await client

    .from("clr_testing_events")

    .update({
      status:
        "succeeded",

      result: {
        archived:
          true,

        archivedAt:
          scenario.archived_at,
      },

      finished_at:
        now(),

      error_code:
        null,
    })

    .eq(
      "id",

      event.id
    )

    .eq(
      "status",

      "running"
    )

    .select(
      EVENT_COLUMNS
    )

    .maybeSingle();

  if (completed.error) {
    unavailable();
  }

  // ==========================================================
  // 8. VERIFY COMPLETED ARCHIVE EVENT
  // ==========================================================

  const saved =
    completed.data ||

    await eventFor(
      client,

      input
    );

  verifyEvent(
    saved,

    admin,

    input
  );

  if (
    saved.status !== "succeeded"
  ) {
    unavailable();
  }

  // ==========================================================
  // 9. RETURN ARCHIVED SCENARIO
  // ==========================================================

  return {
    scenario,

    duplicate,
  };
}

// ============================================================
// SEND JSON RESPONSE
// ============================================================

function send(
  res,
  status,
  body
) {
  res.statusCode = status;

  return res.end(
    JSON.stringify(body)
  );
}

// ============================================================
// CREATE ADMIN TESTING RESET HANDLER
// ============================================================

export function createTestingResetHandler({
  authenticate =
    authenticateTestingAdmin,

  rateLimit =
    adminRateLimit,

  env =
    process.env,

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

      "Authorization, Origin"
    );

    res.setHeader(
      "X-Content-Type-Options",

      "nosniff"
    );

    res.setHeader(
      "X-Robots-Tag",

      "noindex, nofollow"
    );

    try {
      // ======================================================
      // VERIFY SUPPORTED HTTP METHOD
      // ======================================================

      if (
        ![
          "GET",

          "POST",
        ].includes(req.method)
      ) {
        res.setHeader(
          "Allow",

          "GET, POST"
        );

        fail(
          405,

          "METHOD_NOT_ALLOWED",

          "Use GET or POST."
        );
      }

      // ======================================================
      // RATE LIMIT PROTECTION
      // ======================================================

      if (
        rateLimit(req, res)?.allowed === false
      ) {
        fail(
          429,

          "TESTING_RATE_LIMITED",

          "Please try again shortly."
        );
      }

      // ======================================================
      // VERIFY STAGING ENVIRONMENT
      // ======================================================

      checkOrigin(
        req,

        env
      );

      // ======================================================
      // AUTHENTICATE TESTING ADMINISTRATOR
      // ======================================================

      const {
        admin,

        client,
      } = await authenticate(req);

      // ======================================================
      // GET — RETRIEVE SCENARIO ARCHIVE STATUS
      // ======================================================

      if (req.method === "GET") {
        const query =
          req.query ?? {};

        fields(query, [
          "scenarioId",
        ]);

        const scenario =
          await scenarioFor(
            client,

            admin,

            uuid(query.scenarioId)
          );

        return send(
          res,

          200,

          {
            success:
              true,

            ok:
              true,

            simulated:
              true,

            scenario,

            canArchive:
              scenario.status === "active",
          }
        );
      }

      // ======================================================
      // POST — ARCHIVE TESTING SCENARIO
      // ======================================================

      const input =
        readBody(req);

      const result =
        await archiveScenario(
          client,

          admin,

          input,

          now
        );

      // ======================================================
      // RETURN SUCCESSFUL ARCHIVE RESPONSE
      // ======================================================

      return send(
        res,

        200,

        {
          success:
            true,

          ok:
            true,

          simulated:
            true,

          archived:
            true,

          ...result,

          message:
            "Testing scenario archived. Create a new scenario to start another test.",
        }
      );
    } catch (cause) {
      // ======================================================
      // SAFE ERROR RESPONSE
      // ======================================================

      const known =
        cause instanceof TestingMemberError ||

        cause instanceof AdminAuthError ||

        cause instanceof TestingConfigurationError;

      const status =
        known

          ? cause.status

          : 503;

      if (status === 401) {
        res.setHeader(
          "WWW-Authenticate",

          "Bearer"
        );
      }

      return send(
        res,

        status,

        {
          success:
            false,

          ok:
            false,

          code:
            known

              ? cause.code

              : "TESTING_RESET_UNAVAILABLE",

          message:
            known

              ? cause.message

              : "Unable to confirm archive operation. Retry using the same request identifier.",
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createTestingResetHandler();