// api/admin/testing-members.js

// ============================================================
// CARD LEO REWARDS
// FILE 118 — ADMIN TESTING MEMBER API
// ============================================================
//
// GET  /api/admin/testing-members
// GET  /api/admin/testing-members?scenarioId=...
// POST /api/admin/testing-members
//
// Supported actions:
// - create_scenario
// - create_members
//
// Requires:
// - File 112: Testing database
// - File 113: Testing configuration
// - File 114: Administrator authentication
// - File 116: Testing member service
//
// ============================================================

import {
  testingMembers,
  TestingMemberError,
} from "../../lib/testing-members.js";

import {
  authenticateTestingAdmin,
  AdminAuthError,
} from "../../lib/admin-auth.js";

import {
  getTestingConfiguration,
  TestingConfigurationError,
} from "../../lib/testing-config.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

// ============================================================
// CONSTANTS
// ============================================================

const MAX_BODY_BYTES = 65536;

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const SCENARIO_COLUMNS =
  "id,name,status,simulated_at,created_at,archived_at";

// ============================================================
// ERROR HELPERS
// ============================================================

function error(
  status,
  code,
  message
) {
  return new TestingMemberError(
    status,
    code,
    message
  );
}

function invalid() {
  return error(
    400,

    "TESTING_REQUEST_INVALID",

    "Provide a supported testing member request."
  );
}

// ============================================================
// OBJECT VALIDATION
// ============================================================

function object(value) {
  return (
    value !== null &&

    typeof value === "object" &&

    !Array.isArray(value)
  );
}

// ============================================================
// VALIDATE ALLOWED REQUEST FIELDS
// ============================================================

function fields(
  value,
  allowed
) {
  if (
    !object(value) ||

    Object.keys(value).some(
      (key) =>
        !allowed.includes(key)
    )
  ) {
    throw invalid();
  }
}

// ============================================================
// READ AND VALIDATE JSON REQUEST
// ============================================================

function readBody(req) {
  const contentType =
    req.headers?.["content-type"];

  // ==========================================================
  // REQUIRE JSON
  // ==========================================================

  if (
    typeof contentType !== "string" ||

    !/^application\/json(?:\s*;|$)/i.test(
      contentType
    )
  ) {
    throw error(
      415,

      "TESTING_JSON_REQUIRED",

      "Send application/json."
    );
  }

  let body = req.body;

  try {
    // ========================================================
    // SUPPORT BUFFER REQUESTS
    // ========================================================

    if (Buffer.isBuffer(body)) {
      body = body.toString("utf8");
    }

    // ========================================================
    // PARSE JSON STRING
    // ========================================================

    if (typeof body === "string") {
      if (
        Buffer.byteLength(body) >
        MAX_BODY_BYTES
      ) {
        throw invalid();
      }

      body = JSON.parse(body);
    }

    // ========================================================
    // CHECK REQUEST SIZE
    // ========================================================

    if (
      !object(body) ||

      Buffer.byteLength(
        JSON.stringify(body)
      ) > MAX_BODY_BYTES
    ) {
      throw invalid();
    }
  } catch {
    throw invalid();
  }

  return body;
}

// ============================================================
// VERIFY STAGING REQUEST ORIGIN
// ============================================================

function verifyOrigin(
  req,
  env
) {
  const origin =
    req.headers?.origin;

  const fetchSite =
    req.headers?.["sec-fetch-site"];

  const config =
    getTestingConfiguration(env);

  if (
    (
      origin !== undefined &&

      origin !== config.siteOrigin
    ) ||

    (
      fetchSite !== undefined &&

      ![
        "same-origin",

        "none",
      ].includes(fetchSite)
    )
  ) {
    throw error(
      403,

      "TESTING_ORIGIN_FORBIDDEN",

      "Use the dedicated staging administrator site."
    );
  }
}

// ============================================================
// SEND JSON RESPONSE
// ============================================================

function send(
  res,
  status,
  payload
) {
  res.statusCode = status;

  return res.end(
    JSON.stringify(payload)
  );
}

// ============================================================
// SAFE ERROR RESPONSE
// ============================================================

function safeFailure(
  res,
  cause
) {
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

          : "TESTING_MEMBERS_UNAVAILABLE",

      message:
        known

          ? cause.message

          : "Unable to confirm the testing member request. Retry with the same scenario and slots.",
    }
  );
}

// ============================================================
// CREATE TESTING MEMBER API HANDLER
// ============================================================

export function createTestingMembersHandler({
  service =
    testingMembers,

  authenticate =
    authenticateTestingAdmin,

  rateLimit =
    adminRateLimit,

  env =
    process.env,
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

    // ========================================================
    // VALIDATE HTTP METHOD
    // ========================================================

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

      return safeFailure(
        res,

        error(
          405,

          "METHOD_NOT_ALLOWED",

          "Use GET or POST."
        )
      );
    }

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
        throw error(
          429,

          "TESTING_RATE_LIMITED",

          "Too many testing requests. Please try again shortly."
        );
      }

      // ======================================================
      // VERIFY TESTING ENVIRONMENT
      // ======================================================

      verifyOrigin(
        req,

        env
      );

      // ======================================================
      // GET — RETRIEVE TESTING DATA
      // ======================================================

      if (req.method === "GET") {
        const query =
          req.query ?? {};

        fields(query, [
          "scenarioId",
        ]);

        // ====================================================
        // GET MEMBERS FROM A SPECIFIC TESTING SCENARIO
        // ====================================================

        if (
          Object.hasOwn(
            query,

            "scenarioId"
          )
        ) {
          if (
            typeof query.scenarioId !==
              "string" ||

            !UUID.test(
              query.scenarioId
            )
          ) {
            throw invalid();
          }

          const result =
            await service.listMembers(
              req,

              {
                scenarioId:
                  query.scenarioId,
              }
            );

          return send(
            res,

            200,

            {
              success:
                true,

              ok:
                true,

              ...result,
            }
          );
        }

        // ====================================================
        // GET ALL SCENARIOS FOR VERIFIED ADMINISTRATOR
        // ====================================================

        const {
          admin,

          client,
        } = await authenticate(req);

        const result =
          await client

            .from(
              "clr_testing_scenarios"
            )

            .select(
              SCENARIO_COLUMNS
            )

            .eq(
              "created_by_auth_user_id",

              admin.userId
            )

            .order(
              "created_at",

              {
                ascending: false,
              }
            )

            .limit(100);

        if (
          result.error ||

          !Array.isArray(result.data)
        ) {
          throw error(
            503,

            "TESTING_SCENARIOS_UNAVAILABLE",

            "Unable to load testing scenarios."
          );
        }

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

            scenarios:
              result.data,
          }
        );
      }

      // ======================================================
      // POST — PERFORM TESTING OPERATIONS
      // ======================================================

      const body =
        readBody(req);

      let result;

      // ======================================================
      // ACTION 1 — CREATE TESTING SCENARIO
      // ======================================================

      if (
        body.action ===
        "create_scenario"
      ) {
        fields(body, [
          "action",

          "scenarioId",

          "name",
        ]);

        result =
          await service.createScenario(
            req,

            {
              scenarioId:
                body.scenarioId,

              name:
                body.name,
            }
          );
      }

      // ======================================================
      // ACTION 2 — CREATE TEST MEMBERS
      // ======================================================
      //
      // Supports individual member creation or a batch
      // containing up to 50 members.
      //
      // File 116 validates all account details.
      //
      // ======================================================

      else if (
        body.action ===
        "create_members"
      ) {
        fields(body, [
          "action",

          "scenarioId",

          "members",
        ]);

        result =
          await service.createMembers(
            req,

            {
              scenarioId:
                body.scenarioId,

              members:
                body.members,
            }
          );
      }

      // ======================================================
      // UNSUPPORTED ACTION
      // ======================================================

      else {
        throw invalid();
      }

      // ======================================================
      // RETURN SUCCESSFUL TESTING RESULT
      // ======================================================
      //
      // File 116 verifies the administrator, scenario
      // ownership and dedicated staging database.
      //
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

          ...result,
        }
      );
    } catch (cause) {
      // ======================================================
      // HANDLE TESTING ERRORS
      // ======================================================

      return safeFailure(
        res,

        cause
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createTestingMembersHandler();