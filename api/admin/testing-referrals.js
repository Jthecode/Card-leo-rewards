// api/admin/testing-referrals.js

// ============================================================
// CARD LEO REWARDS
// FILE 119 — ADMIN TESTING REFERRAL API
// ============================================================
//
// GET  /api/admin/testing-referrals?scenarioId=...
// POST /api/admin/testing-referrals
//
// Supported action:
//   link_referral
//
// Requires:
// - File 112: Testing database
// - File 113: Testing configuration
// - File 114: Administrator authentication
// - File 116: Testing member service
// - Existing clr_link_referral database procedure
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

const EVENT_COLUMNS =
  "id,scenario_id,signup_id,actor_auth_user_id,event_type,status,input,result,error_code";

const LINK_ERRORS = {
  CLR_SPONSOR_IS_PERMANENT:
    "REFERRAL_SPONSOR_PERMANENT",

  CLR_REFERRAL_CYCLE:
    "REFERRAL_CYCLE_NOT_ALLOWED",

  CLR_CANNOT_ATTACH_SPONSOR_AFTER_PAYMENT:
    "REFERRAL_LINK_REQUIRED_BEFORE_PAYMENT",

  CLR_INVALID_REFERRAL:
    "INVALID_REFERRAL_RELATIONSHIP",
};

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
    "TESTING_REFERRAL_INPUT_INVALID",
    "Provide valid scenario, member, sponsor and request identifiers."
  );
}

function unavailable() {
  fail(
    503,
    "TESTING_REFERRAL_UNAVAILABLE",
    "Referral operation could not be confirmed. Retry using the same request identifier."
  );
}

// ============================================================
// VALIDATE REQUEST FIELDS
// ============================================================

function fields(input, allowed) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !allowed.includes(key)
    )
  ) {
    invalid();
  }
}

// ============================================================
// VALIDATE MEMBER AND SCENARIO UUID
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
// PARSE AND VALIDATE POST REQUEST
// ============================================================

function parseBody(req) {
  const contentType =
    req.headers?.["content-type"];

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
    if (Buffer.isBuffer(body)) {
      body = body.toString("utf8");
    }

    if (typeof body === "string") {
      if (Buffer.byteLength(body) > 8192) {
        invalid();
      }

      body = JSON.parse(body);
    }

    if (
      Buffer.byteLength(
        JSON.stringify(body)
      ) > 8192
    ) {
      invalid();
    }
  } catch {
    invalid();
  }

  fields(body, [
    "action",
    "scenarioId",
    "memberId",
    "referrerId",
    "requestId",
  ]);

  if (
    body.action !== "link_referral"
  ) {
    invalid();
  }

  const input = {
    scenarioId:
      uuid(body.scenarioId),

    memberId:
      uuid(body.memberId),

    referrerId:
      uuid(body.referrerId),

    requestId:
      uuid(body.requestId),
  };

  // Prevent self-referrals.

  if (
    input.memberId === input.referrerId
  ) {
    fail(
      409,
      "REFERRAL_CYCLE_NOT_ALLOWED",
      "A member cannot refer themselves."
    );
  }

  return input;
}

// ============================================================
// VERIFY STAGING REQUEST ORIGIN
// ============================================================

function checkOrigin(req, env) {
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
// VERIFY TESTING SCENARIO OWNERSHIP
// ============================================================

async function requireScenario(
  client,
  admin,
  id,
  active
) {
  const result = await client
    .from("clr_testing_scenarios")
    .select("id,status")
    .eq("id", id)
    .eq(
      "created_by_auth_user_id",
      admin.userId
    )
    .maybeSingle();

  if (result.error) {
    unavailable();
  }

  if (!result.data) {
    fail(
      404,
      "TESTING_SCENARIO_NOT_FOUND",
      "Test scenario not found."
    );
  }

  if (
    active &&
    result.data.status !== "active"
  ) {
    fail(
      409,
      "TESTING_SCENARIO_ARCHIVED",
      "This testing scenario is archived."
    );
  }
}

// ============================================================
// RETRIEVE REGISTERED TEST MEMBERS
// ============================================================

async function registeredMembers(
  client,
  scenarioId
) {
  const result = await client

    .from("clr_testing_members")

    .select(
      "signup_id,slot_number,member:signups(id,first_name,last_name,email,source)"
    )

    .eq(
      "scenario_id",
      scenarioId
    )

    .order("slot_number")

    .limit(500);

  if (
    result.error ||
    !Array.isArray(result.data)
  ) {
    unavailable();
  }

  const members = new Map();

  for (const row of result.data) {
    const member = row.member;

    // Verify that the account belongs to the synthetic
    // member system created in File 116.

    if (
      !UUID.test(row.signup_id || "") ||

      member?.id !== row.signup_id ||

      member.source !== "testing-center" ||

      member.email !==
        `member-${member.id}@cardleo-test.invalid`
    ) {
      unavailable();
    }

    members.set(member.id, {
      id:
        member.id,

      slotNumber:
        row.slot_number,

      firstName:
        member.first_name,

      lastName:
        member.last_name,
    });
  }

  return members;
}

// ============================================================
// RETRIEVE REFERRAL RELATIONSHIPS
// ============================================================

async function listLinks(
  client,
  members
) {
  const ids = [
    ...members.keys(),
  ];

  const links = [];

  // Query members in batches to keep database requests bounded.

  for (
    let offset = 0;
    offset < ids.length;
    offset += 50
  ) {
    const result = await client

      .from("clr_referral_links")

      .select(
        "recruited_signup_id,referrer_signup_id,created_at"
      )

      .in(
        "recruited_signup_id",
        ids.slice(offset, offset + 50)
      );

    if (
      result.error ||
      !Array.isArray(result.data)
    ) {
      unavailable();
    }

    for (const row of result.data) {
      // Both members must belong to the same scenario.

      if (
        !members.has(
          row.recruited_signup_id
        ) ||

        !members.has(
          row.referrer_signup_id
        )
      ) {
        fail(
          409,
          "TESTING_REFERRAL_SCOPE_CONFLICT",
          "A registered test member has a referral outside this scenario."
        );
      }

      links.push({
        memberId:
          row.recruited_signup_id,

        referrerId:
          row.referrer_signup_id,

        createdAt:
          row.created_at,
      });
    }
  }

  return links;
}

// ============================================================
// LOAD EXISTING TESTING EVENT
// ============================================================

async function loadEvent(
  client,
  input
) {
  const result = await client

    .from("clr_testing_events")

    .select(EVENT_COLUMNS)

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
// VERIFY TESTING EVENT IDENTITY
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

    event.signup_id !==
      input.memberId ||

    event.event_type !==
      "link_referral" ||

    event.input?.referrerId !==
      input.referrerId
  ) {
    fail(
      409,
      "TESTING_REQUEST_CONFLICT",
      "This request identifier already belongs to another action."
    );
  }
}

// ============================================================
// START REFERRAL TESTING EVENT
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
        input.memberId,

      request_key:
        input.requestId,

      event_type:
        "link_referral",

      status:
        "running",

      input: {
        referrerId:
          input.referrerId,
      },
    })

    .select(EVENT_COLUMNS)

    .single();

  // New testing event.

  if (
    !result.error &&
    result.data
  ) {
    return result.data;
  }

  // Recover an existing event when the request is retried.

  if (
    result.error?.code !== "23505"
  ) {
    unavailable();
  }

  const existing = await loadEvent(
    client,
    input
  );

  verifyEvent(
    existing,
    admin,
    input
  );

  return existing;
}

// ============================================================
// COMPLETE REFERRAL TESTING EVENT
// ============================================================

async function finishEvent(
  client,
  event,
  admin,
  input,
  patch
) {
  const result = await client

    .from("clr_testing_events")

    .update({
      ...patch,

      finished_at:
        new Date().toISOString(),
    })

    .eq(
      "id",
      event.id
    )

    .eq(
      "status",
      "running"
    )

    .select(EVENT_COLUMNS)

    .maybeSingle();

  if (result.error) {
    unavailable();
  }

  const saved =
    result.data ||
    await loadEvent(
      client,
      input
    );

  verifyEvent(
    saved,
    admin,
    input
  );

  if (
    saved.status !== patch.status
  ) {
    unavailable();
  }

  return saved;
}

// ============================================================
// LINK TEST MEMBER REFERRAL
// ============================================================

async function linkReferral(
  client,
  admin,
  input
) {
  // ==========================================================
  // 1. VERIFY ACTIVE TESTING SCENARIO
  // ==========================================================

  await requireScenario(
    client,
    admin,
    input.scenarioId,
    true
  );

  // ==========================================================
  // 2. LOAD TEST MEMBER REGISTRY
  // ==========================================================

  const members = await registeredMembers(
    client,
    input.scenarioId
  );

  // ==========================================================
  // 3. VERIFY BOTH REFERRAL PARTICIPANTS
  // ==========================================================

  if (
    !members.has(input.memberId) ||

    !members.has(input.referrerId)
  ) {
    fail(
      404,
      "TESTING_MEMBER_NOT_FOUND",
      "Both accounts must be registered in this testing scenario."
    );
  }

  // ==========================================================
  // 4. VERIFY EXISTING REFERRAL RELATIONSHIPS
  // ==========================================================

  await listLinks(
    client,
    members
  );

  // ==========================================================
  // 5. CREATE OR RECOVER TESTING EVENT
  // ==========================================================

  const event = await claimEvent(
    client,
    admin,
    input
  );

  // Already completed request.

  if (event.status === "succeeded") {
    return {
      linked: true,

      duplicate: true,
    };
  }

  // Previously rejected request.

  if (event.status === "failed") {
    fail(
      409,
      event.error_code,
      "The referral request was rejected. Use a new request only after correcting the relationship."
    );
  }

  if (event.status !== "running") {
    unavailable();
  }

  // ==========================================================
  // 6. LINK REFERRAL USING EXISTING DATABASE PROCEDURE
  // ==========================================================
  //
  // The database procedure handles:
  //
  // - Self-referral protection
  // - Circular referral protection
  // - Duplicate referrals
  // - Permanent sponsor assignment
  // - Referral assignment before payment
  //
  // ==========================================================

  const result = await client.rpc(
    "clr_link_referral",

    {
      p_recruit:
        input.memberId,

      p_sponsor:
        input.referrerId,
    }
  );

  // ==========================================================
  // 7. HANDLE REJECTED REFERRAL
  // ==========================================================

  if (result.error) {
    const code =
      Object.hasOwn(
        LINK_ERRORS,
        result.error.message
      )

        ? LINK_ERRORS[result.error.message]

        : null;

    if (!code) {
      unavailable();
    }

    await finishEvent(
      client,
      event,
      admin,
      input,

      {
        status:
          "failed",

        error_code:
          code,
      }
    );

    fail(
      409,
      code,
      "The referral relationship was rejected by the database."
    );
  }

  // ==========================================================
  // 8. VERIFY DATABASE CONFIRMATION
  // ==========================================================

  if (
    result.data?.linked !== true
  ) {
    unavailable();
  }

  // ==========================================================
  // 9. SAVE SUCCESSFUL REFERRAL TEST
  // ==========================================================

  await finishEvent(
    client,
    event,
    admin,
    input,

    {
      status:
        "succeeded",

      result: {
        linked:
          true,

        referrerId:
          input.referrerId,
      },

      error_code:
        null,
    }
  );

  // ==========================================================
  // 10. RETURN REFERRAL RESULT
  // ==========================================================

  return {
    linked:
      true,

    duplicate:
      result.data.duplicate === true,
  };
}

// ============================================================
// JSON RESPONSE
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
// CREATE ADMIN TESTING REFERRAL API
// ============================================================

export function createTestingReferralsHandler({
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

    try {
      // ======================================================
      // HTTP METHOD VALIDATION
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
      // RATE LIMIT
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
      // VERIFY STAGING REQUEST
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
      // GET — RETRIEVE REFERRAL TEAM
      // ======================================================

      if (req.method === "GET") {
        const query =
          req.query ?? {};

        fields(query, [
          "scenarioId",
        ]);

        const scenarioId =
          uuid(query.scenarioId);

        // Verify scenario ownership.

        await requireScenario(
          client,
          admin,
          scenarioId,
          false
        );

        // Retrieve scenario accounts.

        const members =
          await registeredMembers(
            client,
            scenarioId
          );

        // Retrieve referral relationships.

        const links =
          await listLinks(
            client,
            members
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

            scenarioId,

            members:
              [...members.values()],

            links,
          }
        );
      }

      // ======================================================
      // POST — CREATE REFERRAL RELATIONSHIP
      // ======================================================

      const input =
        parseBody(req);

      const result =
        await linkReferral(
          client,
          admin,
          input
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

          ...input,

          ...result,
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

              : "TESTING_REFERRAL_UNAVAILABLE",

          message:
            known

              ? cause.message

              : "Unable to confirm referral operation. Retry with the same request identifier.",
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createTestingReferralsHandler();