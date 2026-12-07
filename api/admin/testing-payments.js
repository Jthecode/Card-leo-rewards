// api/admin/testing-payments.js

/**
 * ============================================================
 * CARD LEO REWARDS
 * FILE 120 — ADMIN TESTING PAYMENT API
 * UPDATED FOR FILE 122
 * ============================================================
 *
 * GET  /api/admin/testing-payments?scenarioId=...
 * GET  /api/admin/testing-payments?scenarioId=...&memberId=...
 * POST /api/admin/testing-payments
 *
 * Supported actions:
 * - enrollment_payment
 * - monthly_payment
 * - founder_payment
 * - failed_payment
 * - reactivation
 * - advance_clock
 * - payout_check
 * - payout_simulation
 * - pool_close
 *
 * All payments, rewards and payouts are simulated.
 *
 * ============================================================
 */

import { createHash } from "node:crypto";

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
  createFinancialSandbox,
  FinancialSandboxError,
} from "../../lib/financial-sandbox.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

// ============================================================
// CONSTANTS
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const PERIOD =
  /^20\d{2}-(0[1-9]|1[0-2])$/;

const ACTIONS = [
  "enrollment_payment",
  "monthly_payment",
  "founder_payment",
  "failed_payment",
  "reactivation",
  "advance_clock",
  "payout_check",
  "payout_simulation",
  "pool_close",
];

const MAX_EVENTS = 500;

// Explicit simulation policy assumptions.

const POLICY = {
  qualification: "first_monthly_payment",
  holdStart: "award_created_at",
  poolSplit: "equal_all_eligible_founders",
};

// ============================================================
// ERROR HELPERS
// ============================================================

function fail(status, code, message) {
  throw new TestingMemberError(
    status,
    code,
    message
  );
}

function invalid() {
  fail(
    400,
    "TESTING_PAYMENT_INPUT_INVALID",
    "Provide a valid simulated payment request."
  );
}

function unavailable() {
  fail(
    503,
    "TESTING_PAYMENT_UNAVAILABLE",
    "Unable to confirm the simulation. Retry with the same request identifier."
  );
}

// ============================================================
// INPUT VALIDATION
// ============================================================

function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !allowed.includes(key)
    )
  ) {
    invalid();
  }
}

function uuid(value) {
  if (
    typeof value !== "string" ||
    !UUID.test(value)
  ) {
    invalid();
  }

  return value.toLowerCase();
}

function modelId(id) {
  return `sim_${uuid(id)}`;
}

// ============================================================
// UNIQUE PAYMENT EVENT SEQUENCE
// ============================================================

function sequenceKey(scenarioId, sequence) {
  const hex = createHash("sha256")
    .update(
      `cardleo-testing-payment:${scenarioId}:${sequence}`
    )
    .digest("hex");

  return (
    `${hex.slice(0, 8)}-` +
    `${hex.slice(8, 12)}-` +
    `5${hex.slice(13, 16)}-` +
    `a${hex.slice(17, 20)}-` +
    `${hex.slice(20, 32)}`
  );
}

// ============================================================
// PARSE AND VALIDATE REQUEST
// ============================================================

function readBody(req) {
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
    "scenarioId",
    "requestId",
    "action",
    "memberId",
    "period",
    "at",
    "awardId",
    "periodStart",
    "periodEnd",
  ]);

  if (!ACTIONS.includes(body.action)) {
    invalid();
  }

  const command = {
    action: body.action,
    requestId: uuid(body.requestId),
  };

  // ==========================================================
  // PAYOUT ELIGIBILITY AND SIMULATED PAYOUT
  // ==========================================================

  if (
    [
      "payout_check",
      "payout_simulation",
    ].includes(body.action)
  ) {
    fields(body, [
      "scenarioId",
      "requestId",
      "action",
      "awardId",
    ]);

    if (
      typeof body.awardId !== "string" ||
      !/^[a-zA-Z0-9:_-]{1,256}$/.test(
        body.awardId
      )
    ) {
      invalid();
    }

    command.awardId = body.awardId;
  }

  // ==========================================================
  // FOUNDER POOL DISTRIBUTION REQUEST
  // ==========================================================

  else if (body.action === "pool_close") {
    fields(body, [
      "scenarioId",
      "requestId",
      "action",
      "periodStart",
      "periodEnd",
    ]);

    if (
      typeof body.periodStart !== "string" ||
      typeof body.periodEnd !== "string"
    ) {
      invalid();
    }

    command.periodStart = body.periodStart;
    command.periodEnd = body.periodEnd;
  }

  // ==========================================================
  // ADVANCE SIMULATED CLOCK
  // ==========================================================

  else if (body.action === "advance_clock") {
    fields(body, [
      "scenarioId",
      "requestId",
      "action",
      "at",
    ]);

    if (
      body.memberId !== undefined ||
      body.period !== undefined ||
      typeof body.at !== "string"
    ) {
      invalid();
    }

    command.at = body.at;
  }

  // ==========================================================
  // MEMBER PAYMENT REQUESTS
  // ==========================================================

  else {
    fields(body, [
      "scenarioId",
      "requestId",
      "action",
      "memberId",
      "period",
    ]);

    command.memberId = uuid(body.memberId);

    if (
      [
        "monthly_payment",
        "failed_payment",
      ].includes(body.action)
    ) {
      if (
        typeof body.period !== "string" ||
        !PERIOD.test(body.period)
      ) {
        invalid();
      }

      command.period = body.period;
    } else if (body.period !== undefined) {
      invalid();
    }

    if (body.at !== undefined) {
      invalid();
    }
  }

  return {
    scenarioId: uuid(body.scenarioId),
    command,
  };
}

// ============================================================
// VERIFY STAGING WEBSITE ORIGIN
// ============================================================

function checkOrigin(req, env) {
  const { siteOrigin } =
    getTestingConfiguration(env);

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

async function scenarioFor(
  client,
  admin,
  id,
  active
) {
  const result = await client
    .from("clr_testing_scenarios")
    .select("id,status,created_at")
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
      "This scenario is archived."
    );
  }

  return result.data;
}

// ============================================================
// LOAD REGISTERED TEST MEMBERS
// ============================================================

async function rosterFor(
  client,
  scenarioId
) {
  const result = await client
    .from("clr_testing_members")
    .select(
      "signup_id,member:signups(id,email,source,state,signup_page)"
    )
    .eq(
      "scenario_id",
      scenarioId
    )
    .limit(500);

  if (
    result.error ||
    !Array.isArray(result.data)
  ) {
    unavailable();
  }

  const roster = new Map();

  // ==========================================================
  // VERIFY SYNTHETIC ACCOUNT IDENTITY
  // ==========================================================

  for (const row of result.data) {
    const member = row.member;

    if (
      member?.id !== row.signup_id ||

      !UUID.test(member?.id || "") ||

      member.source !== "testing-center" ||

      member.email !==
        `member-${member.id}@cardleo-test.invalid` ||

      ![
        "signup.html",
        "founders.html",
      ].includes(member.signup_page)
    ) {
      unavailable();
    }

    roster.set(member.id, {
      id: member.id,

      state: member.state,

      membershipType:
        member.signup_page === "founders.html"
          ? "founder"
          : "regular",

      referrerId: null,
    });
  }

  // ==========================================================
  // LOAD REFERRAL RELATIONSHIPS
  // ==========================================================

  const ids = [...roster.keys()];

  for (
    let offset = 0;
    offset < ids.length;
    offset += 50
  ) {
    const links = await client
      .from("clr_referral_links")
      .select(
        "recruited_signup_id,referrer_signup_id"
      )
      .in(
        "recruited_signup_id",
        ids.slice(offset, offset + 50)
      );

    if (
      links.error ||
      !Array.isArray(links.data)
    ) {
      unavailable();
    }

    for (const link of links.data) {
      if (
        !roster.has(
          link.recruited_signup_id
        ) ||
        !roster.has(
          link.referrer_signup_id
        )
      ) {
        fail(
          409,
          "TESTING_REFERRAL_SCOPE_CONFLICT",
          "Referral relationship crosses scenario boundaries."
        );
      }

      roster.get(
        link.recruited_signup_id
      ).referrerId =
        link.referrer_signup_id;
    }
  }

  return [...roster.values()].sort(
    (a, b) => a.id.localeCompare(b.id)
  );
}

// ============================================================
// SYNCHRONIZE MEMBERS WITH THE FINANCIAL SANDBOX
// ============================================================

function syncRoster(model, roster) {
  if (
    !Array.isArray(roster) ||
    roster.length > 500
  ) {
    unavailable();
  }

  const rows = new Map(
    roster.map(
      (row) => [row.id, row]
    )
  );

  const visiting = new Set();
  const done = new Set();

  // Sponsors must be registered before their recruits.

  function visit(id) {
    if (done.has(id)) {
      return;
    }

    if (
      visiting.has(id) ||
      !rows.has(id)
    ) {
      fail(
        409,
        "TESTING_REFERRAL_SCOPE_CONFLICT",
        "Invalid test referral graph."
      );
    }

    visiting.add(id);

    const row = rows.get(id);
    const memberId = modelId(id);

    if (row.referrerId) {
      visit(row.referrerId);
    }

    const referrerId =
      row.referrerId
        ? modelId(row.referrerId)
        : null;

    let existing;

    try {
      existing = model.getMember(
        memberId
      );
    } catch (error) {
      if (
        error.code !==
        "MODEL_MEMBER_NOT_FOUND"
      ) {
        throw error;
      }
    }

    // ========================================================
    // REGISTER SIMULATED MEMBER
    // ========================================================

    if (!existing) {
      model.registerMember({
        memberId,

        state: row.state,

        membershipType:
          row.membershipType,

        referrerId,
      });
    }

    // ========================================================
    // VERIFY EXISTING SIMULATED MEMBER
    // ========================================================

    else {
      if (
        existing.state !== row.state ||

        existing.membershipType !==
          row.membershipType ||

        (
          existing.referrerId &&
          existing.referrerId !== referrerId
        )
      ) {
        fail(
          409,
          "TESTING_MEMBER_CONFLICT",
          "Simulated member identity changed."
        );
      }

      if (
        !existing.referrerId &&
        referrerId
      ) {
        model.linkReferral({
          memberId,
          referrerId,
        });
      }
    }

    visiting.delete(id);
    done.add(id);
  }

  for (const id of rows.keys()) {
    visit(id);
  }
}

// ============================================================
// EXECUTE FINANCIAL SIMULATION COMMAND
// ============================================================

function execute(model, command) {
  // ==========================================================
  // ADVANCE SIMULATED CLOCK
  // ==========================================================

  if (command.action === "advance_clock") {
    return model.advanceTo({
      at: command.at,
    });
  }

  // ==========================================================
  // CHECK PAYOUT ELIGIBILITY
  // ==========================================================

  if (command.action === "payout_check") {
    return model.payoutEligibility({
      awardId: command.awardId,
    });
  }

  // ==========================================================
  // SIMULATE PAYOUT
  // ==========================================================

  if (
    command.action === "payout_simulation"
  ) {
    return model.simulatePayout({
      requestId:
        modelId(command.requestId),

      awardId:
        command.awardId,
    });
  }

  // ==========================================================
  // SIMULATE THREE-MONTH FOUNDER POOL DISTRIBUTION
  // ==========================================================

  if (command.action === "pool_close") {
    return model.simulatePoolDistribution({
      distributionId:
        modelId(command.requestId),

      periodStart:
        command.periodStart,

      periodEnd:
        command.periodEnd,
    });
  }

  const memberId =
    modelId(command.memberId);

  const paymentId =
    modelId(command.requestId);

  // ==========================================================
  // FAILED MONTHLY PAYMENT
  // ==========================================================

  if (command.action === "failed_payment") {
    return model.recordFailedMonthly({
      memberId,

      period:
        command.period,
    });
  }

  let kind;
  let periods = [];
  let amountCents;

  switch (command.action) {
    // ========================================================
    // $25 ENROLLMENT PAYMENT
    // ========================================================

    case "enrollment_payment":
      kind = "enrollment";

      amountCents =
        PROGRAM_RULES.regular.enrollmentCents;

      break;

    // ========================================================
    // $20 MONTHLY MEMBERSHIP PAYMENT
    // ========================================================

    case "monthly_payment":
      kind = "monthly";

      periods = [command.period];

      amountCents =
        PROGRAM_RULES.regular.monthlyCents;

      break;

    // ========================================================
    // $1,000 FOUNDER MEMBERSHIP
    // ========================================================

    case "founder_payment":
      kind = "founder";

      amountCents =
        PROGRAM_RULES.founder.purchaseCents;

      break;

    // ========================================================
    // REACTIVATION AND ARREARS
    // ========================================================

    case "reactivation":
      kind = "arrears";

      periods =
        model.getMember(
          memberId
        ).missedPeriods;

      if (!periods.length) {
        fail(
          409,
          "NO_MISSED_PAYMENTS",
          "No missed simulated payments."
        );
      }

      amountCents =
        periods.length *
        PROGRAM_RULES.regular.monthlyCents;

      break;

    default:
      invalid();
  }

  // ==========================================================
  // RECORD SIMULATED PAYMENT
  // ==========================================================

  return model.recordPayment({
    memberId,

    paymentId,

    kind,

    amountCents,

    currency:
      PROGRAM_RULES.currency,

    periods,
  });
}

// ============================================================
// LOAD PERSISTENT FINANCIAL EVENT HISTORY
// ============================================================

async function eventsFor(
  client,
  scenarioId
) {
  const result = await client
    .from("clr_testing_events")
    .select(
      "request_key,event_type,status,input,result"
    )
    .eq("scenario_id", scenarioId)
    .in("event_type", ACTIONS)
    .limit(MAX_EVENTS + 1);

  if (
    result.error ||

    !Array.isArray(result.data) ||

    result.data.length > MAX_EVENTS
  ) {
    unavailable();
  }

  const events = result.data.sort(
    (a, b) =>
      a.input?.sequence -
      b.input?.sequence
  );

  // ==========================================================
  // VERIFY PERSISTENT EVENT SEQUENCE
  // ==========================================================

  for (
    let index = 0;
    index < events.length;
    index++
  ) {
    const row = events[index];
    const sequence = index + 1;

    if (
      row.status !== "succeeded" ||

      row.input?.sequence !== sequence ||

      row.request_key !==
        sequenceKey(
          scenarioId,
          sequence
        ) ||

      row.event_type !==
        row.input?.command?.action
    ) {
      unavailable();
    }
  }

  return events;
}

// ============================================================
// REPLAY SAVED PAYMENT AND PAYOUT SCENARIO
// ============================================================

export function replayScenarioPayments(
  scenario,
  events,
  roster
) {
  const startAt = new Date(
    scenario.created_at
  ).toISOString();

  // Start the simulated founder pool at the first day
  // of the scenario's starting month.

  const poolAnchor =
    `${startAt.slice(0, 7)}-01T00:00:00.000Z`;

  const model = createFinancialSandbox({
    startAt,

    policy: {
      ...POLICY,
      poolAnchor,
    },
  });

  // ==========================================================
  // RESTORE SAVED SIMULATION
  // ==========================================================

  for (const event of events) {
    syncRoster(
      model,
      event.input.roster
    );

    execute(
      model,
      event.input.command
    );
  }

  syncRoster(
    model,
    roster
  );

  return model;
}

// ============================================================
// JSON RESPONSE
// ============================================================

function send(res, status, body) {
  res.statusCode = status;

  return res.end(
    JSON.stringify(body)
  );
}

// ============================================================
// CREATE ADMIN TESTING PAYMENT HANDLER
// ============================================================

export function createTestingPaymentsHandler({
  authenticate = authenticateTestingAdmin,

  rateLimit = adminRateLimit,

  env = process.env,

  allowedActions = ACTIONS,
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
      // VALIDATE HTTP METHOD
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

      checkOrigin(req, env);

      // ======================================================
      // AUTHENTICATE ADMINISTRATOR
      // ======================================================

      const {
        admin,
        client,
      } = await authenticate(req);

      // ======================================================
      // PARSE REQUEST
      // ======================================================

      const input =
        req.method === "POST"
          ? readBody(req)
          : null;

      // Required for File 122 payout action restrictions.

      if (
        input &&
        !allowedActions.includes(
          input.command.action
        )
      ) {
        invalid();
      }

      const query = req.query ?? {};

      if (!input) {
        fields(query, [
          "scenarioId",
          "memberId",
        ]);
      }

      const scenarioId =
        input
          ? input.scenarioId
          : uuid(query.scenarioId);

      // ======================================================
      // VERIFY TESTING SCENARIO
      // ======================================================

      const scenario =
        await scenarioFor(
          client,
          admin,
          scenarioId,
          Boolean(input)
        );

      // ======================================================
      // LOAD TEST MEMBERS AND FINANCIAL HISTORY
      // ======================================================

      const [
        events,
        roster,
      ] = await Promise.all([
        eventsFor(
          client,
          scenarioId
        ),

        rosterFor(
          client,
          scenarioId
        ),
      ]);

      // ======================================================
      // RESTORE PERSISTENT SIMULATION
      // ======================================================

      const model =
        replayScenarioPayments(
          scenario,
          events,
          roster
        );

      // ======================================================
      // GET — RETRIEVE SIMULATED FINANCIAL RESULTS
      // ======================================================

      if (!input) {
        const memberId =
          query.memberId === undefined
            ? null
            : uuid(query.memberId);

        if (
          memberId &&

          !roster.some(
            (row) => row.id === memberId
          )
        ) {
          fail(
            404,
            "TESTING_MEMBER_NOT_FOUND",
            "Test member not found."
          );
        }

        return send(res, 200, {
          success: true,

          ok: true,

          simulated: true,

          scenarioId,

          snapshot:
            model.getSnapshot(),

          ...(
            memberId
              ? {
                  profile:
                    model.getMemberProfile({
                      memberId:
                        modelId(memberId),
                    }),
                }
              : {}
          ),
        });
      }

      // ======================================================
      // POST — EXECUTE FINANCIAL COMMAND
      // ======================================================

      const command =
        input.command;

      if (
        command.memberId &&

        !roster.some(
          (row) =>
            row.id === command.memberId
        )
      ) {
        fail(
          404,
          "TESTING_MEMBER_NOT_FOUND",
          "Test member not found."
        );
      }

      // ======================================================
      // DUPLICATE PAYMENT AND PAYOUT PROTECTION
      // ======================================================

      const previous = events.find(
        (event) =>
          event.input.command.requestId ===
          command.requestId
      );

      if (previous) {
        if (
          JSON.stringify(
            previous.input.command
          ) !== JSON.stringify(command)
        ) {
          fail(
            409,
            "TESTING_REQUEST_CONFLICT",
            "Request identifier already belongs to another action."
          );
        }

        return send(res, 200, {
          success: true,

          ok: true,

          simulated: true,

          duplicate: true,

          result:
            previous.result,

          snapshot:
            model.getSnapshot(),
        });
      }

      // ======================================================
      // VALIDATE TEST EVENT CAPACITY
      // ======================================================

      if (
        events.length >= MAX_EVENTS
      ) {
        fail(
          409,
          "TESTING_EVENT_LIMIT",
          "Start another scenario after 500 simulated events."
        );
      }

      // ======================================================
      // EXECUTE PAYMENT OR PAYOUT SIMULATION
      // ======================================================

      const result = execute(
        model,
        command
      );

      const sequence =
        events.length + 1;

      // ======================================================
      // SAVE FINANCIAL EVENT
      // ======================================================

      const saved = await client
        .from("clr_testing_events")
        .insert({
          scenario_id:
            scenarioId,

          actor_auth_user_id:
            admin.userId,

          signup_id:
            command.memberId ?? null,

          request_key:
            sequenceKey(
              scenarioId,
              sequence
            ),

          event_type:
            command.action,

          status:
            "succeeded",

          input: {
            sequence,
            command,
            roster,
          },

          result,

          finished_at:
            new Date().toISOString(),
        })
        .select("id")
        .single();

      // ======================================================
      // HANDLE CONCURRENT FINANCIAL COMMANDS
      // ======================================================

      if (
        saved.error?.code === "23505"
      ) {
        fail(
          409,
          "TESTING_PAYMENT_RETRY",
          "Another testing command was saved. Retry with the same request identifier."
        );
      }

      if (
        saved.error ||
        !saved.data
      ) {
        unavailable();
      }

      // ======================================================
      // RETURN UPDATED SIMULATED RESULTS
      // ======================================================

      return send(res, 200, {
        success: true,

        ok: true,

        simulated: true,

        duplicate: false,

        result,

        snapshot:
          model.getSnapshot(),
      });
    } catch (cause) {
      // ======================================================
      // SAFE ERROR RESPONSE
      // ======================================================

      const known =
        cause instanceof TestingMemberError ||

        cause instanceof AdminAuthError ||

        cause instanceof TestingConfigurationError ||

        cause instanceof FinancialSandboxError;

      const status =
        cause instanceof FinancialSandboxError
          ? 409
          : known
            ? cause.status
            : 503;

      if (status === 401) {
        res.setHeader(
          "WWW-Authenticate",
          "Bearer"
        );
      }

      return send(res, status, {
        success: false,

        ok: false,

        code:
          known
            ? cause.code
            : "TESTING_PAYMENT_UNAVAILABLE",

        message:
          known
            ? cause.message
            : "Unable to confirm simulation. Retry with the same request identifier.",
      });
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createTestingPaymentsHandler();