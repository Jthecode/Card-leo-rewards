/**
 * File 125 — api/admin/financial-test-runs.js
 *
 * Card Leo Rewards
 * Financial Testing & Interactive Scenario Reports
 *
 * GET:
 *   ?runId=UUID
 *   ?status=passed&after=UUID&limit=25
 *   ?scenarioId=UUID
 *
 * POST:
 *   {
 *     action: "run_model",
 *     requestId: "UUID",
 *     confirm: true,
 *     fixture: {
 *       startAt?,
 *       policy?,
 *       commands: []
 *     }
 *   }
 *
 * Interactive scenario reports require the verified
 * staging environment and administrator permissions.
 */

import { createHash } from "node:crypto";

import {
  authenticateAdmin,
  createTestingAdminAuth,
  AdminAuthError,
  ADMIN_PERMISSION_GROUPS
} from "../../lib/admin-auth.js";

import {
  runFinancialSandbox,
  FinancialSandboxError,
  FINANCIAL_SANDBOX_VERSION,
  FINANCIAL_SANDBOX_SCOPE
} from "../../lib/financial-sandbox.js";

import {
  createTestingPaymentsHandler
} from "./testing-payments.js";

import {
  PROGRAM_RULES
} from "../../lib/program-rules.js";

import {
  adminRateLimit
} from "../../lib/rate-limit.js";

/* ======================================================
   CONFIGURATION
====================================================== */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HASH = /^[0-9a-f]{64}$/;

const STATUSES = [
  "queued",
  "running",
  "passed",
  "failed",
  "canceled"
];

const REQUIRED =
  ADMIN_PERMISSION_GROUPS.FINANCIAL_TESTING;

const TABLE = "clr_financial_test_runs";

const MODEL_REFERENCE =
  "in-memory:financial-model-v1";

const COLUMNS = [
  "id",
  "requested_by_auth_user_id",
  "sandbox_project_reference",
  "stripe_mode",
  "status",
  "source_version",
  "results",
  "started_at",
  "finished_at",
  "created_at"
].join(",");

const SOURCE =
  `rules:${PROGRAM_RULES.version};model:${FINANCIAL_SANDBOX_VERSION}`;

const TOTAL_KEYS = [
  "paymentCount",
  "enrollmentCollectedCents",
  "founderCollectedCents",
  "monthlyCollectedCents",
  "companyAllocatedCents",
  "unallocatedReferralCents",
  "poolContributedCents",
  "poolAwardedCents",
  "poolUncommittedCents",
  "bonusLiabilityCents",
  "simulatedPaidCents",
  "modelCashCents"
];

const MODEL_ERRORS = new Set([
  "ARREARS_MISMATCH",
  "CLOCK_BACKWARDS",
  "DUPLICATE_PERIOD",
  "FOUNDER_MONTHLY_EXEMPT",
  "FOUNDER_STATE_FULL",
  "FUTURE_PERIOD",
  "IMMUTABLE_MEMBER_CONFLICT",
  "INVALID_AMOUNT",
  "INVALID_ENROLLMENT_PAYMENT",
  "INVALID_EXPECTATION",
  "INVALID_FOUNDER_PAYMENT",
  "INVALID_MEMBERSHIP_TYPE",
  "INVALID_MODEL_ID",
  "INVALID_MODEL_PAYMENT",
  "INVALID_MODEL_POLICY",
  "INVALID_MODEL_TIME",
  "INVALID_MONTHLY_PAYMENT",
  "INVALID_PERIOD",
  "INVALID_PERIODS",
  "INVALID_POOL_ANCHOR",
  "INVALID_POOL_PERIOD",
  "INVALID_SANDBOX_INPUT",
  "INVALID_STATE",
  "MODEL_AWARD_NOT_FOUND",
  "MODEL_COMMAND_LIMIT",
  "MODEL_LIMIT",
  "MODEL_MEMBER_NOT_FOUND",
  "MODEL_PAYOUT_BLOCKED",
  "MODEL_POOL_TOO_SMALL",
  "NO_ELIGIBLE_MODEL_FOUNDERS",
  "PAID_PERIOD_CONFLICT",
  "PAYMENT_REPLAY_CONFLICT",
  "PAYOUT_REPLAY_CONFLICT",
  "PERIOD_ALREADY_PAID",
  "PERIOD_NOT_ENDED",
  "POOL_PERIOD_ALREADY_ALLOCATED",
  "POOL_POLICY_UNRESOLVED",
  "POOL_REPLAY_CONFLICT",
  "REFERRAL_CYCLE",
  "UNKNOWN_MODEL_OPERATION"
]);

const OPERATIONS = [
  "register_member",
  "link_referral",
  "member_profile",
  "record_payment",
  "fail_monthly",
  "advance_to",
  "check_payout",
  "simulate_payout",
  "distribute_pool"
];

/* ======================================================
   VALIDATION HELPERS
====================================================== */

const object = value =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const timestamp = value =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value));

const count = value =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0;

class TestRunError extends Error {
  constructor(status, code, message) {
    super(message);

    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new TestRunError(
    503,
    "TEST_RUN_NOT_CONFIRMED",
    "Test evidence could not be verified or saved. " +
    "Look up the same requestId before retrying. " +
    "No real payment was executed."
  );

const invalid = () =>
  new TestRunError(
    400,
    "INVALID_TEST_RUN_REQUEST",
    "Use supported test-run fields, a UUID requestId, " +
    "and 1..200 model commands."
  );

const conflict = () =>
  new TestRunError(
    409,
    "TEST_RUN_ID_CONFLICT",
    "This requestId cannot be used for that fixture. " +
    "Review the saved run before starting a different request."
  );

function keys(value, allowed) {
  if (
    !object(value) ||
    Object.keys(value).some(
      key => !allowed.includes(key)
    )
  ) {
    throw invalid();
  }
}

function id(value) {
  if (
    typeof value !== "string" ||
    !UUID.test(value)
  ) {
    throw invalid();
  }

  return value.toLowerCase();
}

/* ======================================================
   CANONICAL FIXTURE VALIDATION
====================================================== */

function canonical(value, depth = 0) {
  if (depth > 16) {
    throw invalid();
  }

  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (
    typeof value === "number" &&
    Number.isFinite(value)
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    if (value.length > 200) {
      throw invalid();
    }

    return value.map(
      item => canonical(item, depth + 1)
    );
  }

  if (
    object(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const names = Object.keys(value).sort();

    if (
      names.length > 100 ||
      names.some(
        key => [
          "__proto__",
          "constructor",
          "prototype"
        ].includes(key)
      )
    ) {
      throw invalid();
    }

    return Object.fromEntries(
      names.map(key => [
        key,
        canonical(value[key], depth + 1)
      ])
    );
  }

  throw invalid();
}

/* ======================================================
   REQUEST BODY
====================================================== */

function parseBody(req) {
  const contentType =
    req.headers?.["content-type"];

  if (
    typeof contentType !== "string" ||
    !/^application\/json(?:\s*;|$)/i.test(contentType)
  ) {
    throw new TestRunError(
      415,
      "JSON_REQUIRED",
      "Send application/json."
    );
  }

  let body = req.body;

  if (typeof body === "string") {
    if (Buffer.byteLength(body) > 65536) {
      throw invalid();
    }

    try {
      body = JSON.parse(body);
    } catch {
      throw invalid();
    }
  }

  keys(body, [
    "action",
    "requestId",
    "confirm",
    "fixture"
  ]);

  if (
    body.action !== "run_model" ||
    body.confirm !== true
  ) {
    throw invalid();
  }

  const requestId = id(body.requestId);

  const fixture = canonical(body.fixture);

  keys(fixture, [
    "startAt",
    "policy",
    "commands"
  ]);

  if (
    !Array.isArray(fixture.commands) ||
    !fixture.commands.length ||
    fixture.commands.length > 200
  ) {
    throw invalid();
  }

  for (const command of fixture.commands) {
    keys(command, [
      "operation",
      "input",
      "expectError"
    ]);

    if (
      !OPERATIONS.includes(command.operation) ||
      (
        command.expectError !== undefined &&
        !MODEL_ERRORS.has(command.expectError)
      )
    ) {
      throw invalid();
    }
  }

  const serialized = JSON.stringify(fixture);

  if (Buffer.byteLength(serialized) > 65536) {
    throw invalid();
  }

  return {
    requestId,
    fixture,

    digest: createHash("sha256")
      .update(serialized)
      .digest("hex")
  };
}

/* ======================================================
   ORIGIN VALIDATION
====================================================== */

function ownOrigin(req, env) {
  let configured;

  try {
    configured = new URL(
      env.CARDLEO_SITE_URL ||
      env.APP_BASE_URL ||
      "https://www.cardleorewards.com"
    );
  } catch {
    throw unavailable();
  }

  if (
    configured.protocol !== "https:" ||
    configured.username ||
    configured.password
  ) {
    throw unavailable();
  }

  const allowed = new Set([
    configured.origin,
    "https://cardleorewards.com",
    "https://www.cardleorewards.com"
  ]);

  const origin = req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    (
      origin != null &&
      (
        typeof origin !== "string" ||
        !allowed.has(origin)
      )
    ) ||
    (
      !origin &&
      site &&
      !["same-origin", "none"].includes(site)
    )
  ) {
    throw new TestRunError(
      403,
      "ORIGIN_NOT_ALLOWED",
      "Use the Card Leo administrator site."
    );
  }
}

/* ======================================================
   HISTORY FILTERS
====================================================== */

function filtersFor(query = {}) {
  keys(query, [
    "runId",
    "status",
    "after",
    "limit"
  ]);

  if (
    Object.values(query).some(
      value =>
        typeof value !== "string" ||
        !value
    )
  ) {
    throw invalid();
  }

  if (query.runId) {
    if (Object.keys(query).length !== 1) {
      throw invalid();
    }

    return {
      runId: id(query.runId)
    };
  }

  const limit =
    query.limit === undefined
      ? 25
      : Number(query.limit);

  if (
    (
      query.limit !== undefined &&
      !/^\d+$/.test(query.limit)
    ) ||
    !count(limit) ||
    limit < 1 ||
    limit > 50 ||
    (
      query.status &&
      !STATUSES.includes(query.status)
    )
  ) {
    throw invalid();
  }

  return {
    status: query.status || null,

    after:
      query.after
        ? id(query.after)
        : null,

    limit
  };
}

/* ======================================================
   MODEL POLICY
====================================================== */

function safePolicy(value) {
  if (
    !object(value) ||
    ![
      null,
      "first_monthly_payment",
      "monthly_or_paid_founder"
    ].includes(value.qualification) ||
    ![
      null,
      "award_created_at"
    ].includes(value.holdStart) ||
    ![
      null,
      "equal_all_eligible_founders"
    ].includes(value.poolSplit) ||
    (
      value.poolAnchor !== null &&
      (
        !timestamp(value.poolAnchor) ||
        !/^20\d{2}-\d{2}-01T00:00:00\.000Z$/.test(
          value.poolAnchor
        )
      )
    )
  ) {
    throw unavailable();
  }

  return {
    qualification: value.qualification,
    holdStart: value.holdStart,
    poolSplit: value.poolSplit,
    poolAnchor: value.poolAnchor
  };
}

/* ======================================================
   FINANCIAL TEST EVIDENCE
====================================================== */

function evidenceFor(model, digest) {
  if (
    model?.scope !== FINANCIAL_SANDBOX_SCOPE ||
    !["PASS", "FAIL"].includes(model.status) ||
    model.productionVerified !== false ||
    model.providerVerified !== false ||
    model.databaseVerified !== false ||
    !Array.isArray(model.results) ||
    !model.results.length ||
    model.results.length > 200 ||
    model.snapshot?.version !== FINANCIAL_SANDBOX_VERSION
  ) {
    throw unavailable();
  }

  const snapshot = model.snapshot;

  const checks = model.results.map(item => {
    if (
      !count(item.index) ||
      !OPERATIONS.includes(item.operation) ||
      !["PASS", "FAIL"].includes(item.status)
    ) {
      throw unavailable();
    }

    const errorCode =
      item.errorCode ?? null;

    const expectedError =
      item.expectedError ?? null;

    if (
      [errorCode, expectedError].some(
        value =>
          value !== null &&
          (
            typeof value !== "string" ||
            !MODEL_ERRORS.has(value)
          )
      )
    ) {
      throw unavailable();
    }

    return {
      index: item.index,
      operation: item.operation,
      status: item.status,
      errorCode,
      expectedError
    };
  });

  if (
    checks.some(
      (item, index) => item.index !== index
    ) ||
    (
      checks.every(item => item.status === "PASS")
        ? "PASS"
        : "FAIL"
    ) !== model.status
  ) {
    throw unavailable();
  }

  if (
    !Array.isArray(snapshot.members) ||
    !Array.isArray(snapshot.awards) ||
    !object(snapshot.totals)
  ) {
    throw unavailable();
  }

  const totals = Object.fromEntries(
    TOTAL_KEYS.map(key => {
      const value = snapshot.totals[key];

      if (!count(value)) {
        throw unavailable();
      }

      return [key, value];
    })
  );

  return {
    evidenceVersion: 1,

    scope: FINANCIAL_SANDBOX_SCOPE,

    executionMode: "in_memory",

    fixtureDigest: digest,

    modelVersion: FINANCIAL_SANDBOX_VERSION,

    rulesVersion: PROGRAM_RULES.version,

    modelStatus: model.status,

    policyAssumptions:
      safePolicy(snapshot.policyAssumptions),

    livePolicyApproved: false,
    productionVerified: false,
    providerVerified: false,
    databaseVerified: false,
    realPaymentsExecuted: false,

    summary: {
      commandCount: checks.length,

      passedCommands:
        checks.filter(
          item => item.status === "PASS"
        ).length,

      failedCommands:
        checks.filter(
          item => item.status === "FAIL"
        ).length,

      memberCount: snapshot.members.length,

      awardCount: snapshot.awards.length,

      totals
    },

    checks,

    note:
      "Model command expectations only. No real provider, " +
      "database financial workflow or production readiness was verified."
  };
}

/* ======================================================
   STORED RUN SERIALIZATION
====================================================== */

function safeRun(row, ownerId) {
  if (
    !row ||
    !UUID.test(row.id || "") ||
    row.requested_by_auth_user_id !== ownerId ||
    !STATUSES.includes(row.status) ||
    row.stripe_mode !== "test" ||
    !timestamp(row.created_at) ||
    (
      [
        "passed",
        "failed",
        "canceled"
      ].includes(row.status) &&
      !timestamp(row.finished_at)
    )
  ) {
    throw unavailable();
  }

  const result = {
    id: row.id,

    status: row.status,

    createdAt:
      new Date(row.created_at).toISOString(),

    startedAt:
      timestamp(row.started_at)
        ? new Date(row.started_at).toISOString()
        : null,

    finishedAt:
      timestamp(row.finished_at)
        ? new Date(row.finished_at).toISOString()
        : null,

    executionMode: "not_verified",

    evidenceAvailable: false,

    evidence: null,

    productionVerified: false,

    providerVerified: false,

    databaseVerified: false,

    stripeSandboxExecuted: false
  };

  const evidence = row.results;

  if (
    !object(evidence) ||
    evidence.scope !== FINANCIAL_SANDBOX_SCOPE ||
    evidence.evidenceVersion !== 1
  ) {
    return result;
  }

  if (
    row.sandbox_project_reference !== MODEL_REFERENCE ||
    evidence.executionMode !== "in_memory" ||
    !HASH.test(evidence.fixtureDigest || "") ||
    evidence.modelVersion !== FINANCIAL_SANDBOX_VERSION ||
    evidence.rulesVersion !== PROGRAM_RULES.version ||
    row.source_version !== SOURCE ||
    evidence.productionVerified !== false ||
    evidence.providerVerified !== false ||
    evidence.databaseVerified !== false ||
    evidence.realPaymentsExecuted !== false ||
    evidence.livePolicyApproved !== false ||
    !["PASS", "FAIL"].includes(evidence.modelStatus) ||
    row.status !== (
      evidence.modelStatus === "PASS"
        ? "passed"
        : "failed"
    ) ||
    !object(evidence.summary) ||
    !Array.isArray(evidence.checks) ||
    evidence.checks.length < 1 ||
    evidence.checks.length > 200
  ) {
    throw unavailable();
  }

  const summary = evidence.summary;

  if (
    ![
      summary.commandCount,
      summary.passedCommands,
      summary.failedCommands,
      summary.memberCount,
      summary.awardCount
    ].every(count) ||
    summary.commandCount !== evidence.checks.length ||
    summary.passedCommands + summary.failedCommands !==
      summary.commandCount ||
    !object(summary.totals)
  ) {
    throw unavailable();
  }

  const checks = evidence.checks.map((item, index) => {
    if (
      !item ||
      item.index !== index ||
      !OPERATIONS.includes(item.operation) ||
      !["PASS", "FAIL"].includes(item.status) ||
      [item.errorCode, item.expectedError].some(
        value =>
          value !== null &&
          (
            typeof value !== "string" ||
            !MODEL_ERRORS.has(value)
          )
      )
    ) {
      throw unavailable();
    }

    return {
      index,
      operation: item.operation,
      status: item.status,
      errorCode: item.errorCode,
      expectedError: item.expectedError
    };
  });

  if (
    checks.filter(
      item => item.status === "PASS"
    ).length !== summary.passedCommands ||
    (
      summary.failedCommands === 0
        ? "PASS"
        : "FAIL"
    ) !== evidence.modelStatus
  ) {
    throw unavailable();
  }

  const totals = Object.fromEntries(
    TOTAL_KEYS.map(key => {
      if (!count(summary.totals[key])) {
        throw unavailable();
      }

      return [
        key,
        summary.totals[key]
      ];
    })
  );

  result.executionMode = "in_memory";

  result.evidenceAvailable = true;

  result.evidence = {
    evidenceVersion: 1,

    scope: FINANCIAL_SANDBOX_SCOPE,

    modelVersion: evidence.modelVersion,

    rulesVersion: evidence.rulesVersion,

    fixtureDigest: evidence.fixtureDigest,

    modelStatus: evidence.modelStatus,

    policyAssumptions:
      safePolicy(evidence.policyAssumptions),

    livePolicyApproved: false,

    productionVerified: false,

    providerVerified: false,

    databaseVerified: false,

    realPaymentsExecuted: false,

    summary: {
      commandCount: summary.commandCount,

      passedCommands: summary.passedCommands,

      failedCommands: summary.failedCommands,

      memberCount: summary.memberCount,

      awardCount: summary.awardCount,

      totals
    },

    checks,

    note:
      "Model evidence only. No real payment, provider settlement " +
      "or database financial workflow was verified."
  };

  return result;
}

/* ======================================================
   INTERACTIVE TESTING SCENARIO REPORT
====================================================== */

/**
 * File 120 verifies the staging environment,
 * administrator permissions, scenario ownership,
 * and synthetic member records.
 *
 * The report is generated by replaying the persisted
 * financial simulation events.
 */

async function scenarioReport(
  req,
  handlePayments,
  now
) {
  const query = req.query || {};

  keys(query, [
    "scenarioId"
  ]);

  const scenarioId = id(query.scenarioId);

  if (
    req.body != null &&
    (
      !object(req.body) ||
      Object.keys(req.body).length
    )
  ) {
    throw invalid();
  }

  let response;

  const adapter = {
    statusCode: 200,

    setHeader() {},

    end(value) {
      response = {
        status: this.statusCode,
        body: JSON.parse(value)
      };
    }
  };

  await handlePayments(
    {
      ...req,

      query: {
        scenarioId
      }
    },
    adapter
  );

  if (!response) {
    throw unavailable();
  }

  if (response.status !== 200) {
    return response;
  }

  const payload = response.body;

  const snapshot = payload.snapshot;

  if (
    payload.success !== true ||
    payload.simulated !== true ||
    payload.scenarioId !== scenarioId ||
    snapshot?.scope !== FINANCIAL_SANDBOX_SCOPE ||
    snapshot.version !== FINANCIAL_SANDBOX_VERSION ||
    snapshot.productionVerified !== false ||
    snapshot.providerVerified !== false ||
    snapshot.databaseVerified !== false ||
    !Array.isArray(snapshot.members) ||
    !Array.isArray(snapshot.awards)
  ) {
    throw unavailable();
  }

  return {
    status: 200,

    body: {
      ok: true,

      success: true,

      readOnly: true,

      simulated: true,

      report: {
        evidenceVersion: 1,

        scope: FINANCIAL_SANDBOX_SCOPE,

        executionMode: "staging_scenario_replay",

        scenarioId,

        generatedAt:
          new Date(now()).toISOString(),

        modelVersion:
          FINANCIAL_SANDBOX_VERSION,

        rulesVersion:
          PROGRAM_RULES.version,

        summary: {
          memberCount:
            snapshot.members.length,

          awardCount:
            snapshot.awards.length,

          totals:
            snapshot.totals
        },

        snapshot,

        livePolicyApproved: false,

        realPaymentsExecuted: false,

        stripeSandboxExecuted: false,

        productionVerified: false,

        providerVerified: false,

        databaseVerified: false
      }
    }
  };
}

/* ======================================================
   MAIN API HANDLER
====================================================== */

export function createFinancialTestRunsHandler({
  env = process.env,

  authenticate = authenticateAdmin,

  rateLimit = adminRateLimit,

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  runModel = runFinancialSandbox,

  now = () => Date.now(),

  timeoutMs = 5000,

  paymentsHandler = createTestingPaymentsHandler({
    env,

    authenticate:
      createTestingAdminAuth({ env }),

    rateLimit:
      () => ({ allowed: true })
  })
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000
  ) {
    throw new TypeError(
      "Invalid test-run timeout."
    );
  }

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vary",
      "Authorization"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    const reply = (status, body) =>
      res.status(status).json({
        ...body,

        productionVerified: false,

        providerVerified: false,

        databaseVerified: false
      });

    /* --------------------------------------------------
       FEATURE STATUS
    -------------------------------------------------- */

    if (
      env.CARDLEO_FINANCIAL_TESTER_ENABLED !== "true"
    ) {
      return reply(404, {
        ok: false,
        success: false,
        code: "NOT_FOUND"
      });
    }

    if (!["GET", "POST"].includes(req.method)) {
      res.setHeader(
        "Allow",
        "GET, POST"
      );

      return reply(405, {
        ok: false,
        success: false,
        code: "METHOD_NOT_ALLOWED"
      });
    }

    let requestId = null;

    /* --------------------------------------------------
       DATABASE TIMEOUT
    -------------------------------------------------- */

    async function bounded(operation) {
      let timer;

      try {
        return await Promise.race([
          Promise.resolve(operation),

          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(unavailable()),
              timeoutMs
            );
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function read(query) {
      const result = await bounded(
        query.abortSignal(
          AbortSignal.timeout(timeoutMs)
        )
      );

      if (result?.error) {
        throw unavailable();
      }

      return result?.data;
    }

    try {
      /* ----------------------------------------------
         RATE LIMIT
      ---------------------------------------------- */

      if (
        rateLimit(req, res)?.allowed === false
      ) {
        throw new TestRunError(
          429,
          "ADMIN_RATE_LIMITED",
          "Too many test requests. Try again shortly."
        );
      }

      /* ----------------------------------------------
         INTERACTIVE SCENARIO REPORT
      ---------------------------------------------- */

      if (
        req.method === "GET" &&
        Object.hasOwn(
          req.query || {},
          "scenarioId"
        )
      ) {
        const report = await bounded(
          scenarioReport(
            req,
            paymentsHandler,
            now
          )
        );

        if (report.status === 401) {
          res.setHeader(
            "WWW-Authenticate",
            "Bearer"
          );
        }

        return reply(
          report.status,
          report.body
        );
      }

      /* ----------------------------------------------
         ADMIN AUTHENTICATION
      ---------------------------------------------- */

      const admin = await bounded(
        authenticate(req, {
          requiredPermissions: REQUIRED
        })
      );

      if (
        !UUID.test(admin?.id || "") ||
        !REQUIRED.every(
          key => admin.permissions?.[key] === true
        )
      ) {
        throw new TestRunError(
          403,
          "ADMIN_PERMISSION_REQUIRED",
          "Rewards management and audit permissions are required."
        );
      }

      const client = await bounded(
        getClient()
      );

      /* ----------------------------------------------
         GET FINANCIAL TEST HISTORY
      ---------------------------------------------- */

      if (req.method === "GET") {
        const filters = filtersFor(
          req.query || {}
        );

        if (
          req.body != null &&
          (
            !object(req.body) ||
            Object.keys(req.body).length
          )
        ) {
          throw invalid();
        }

        let query = client
          .from(TABLE)
          .select(COLUMNS)
          .eq(
            "requested_by_auth_user_id",
            admin.id
          );

        /* --------------------------------------------
           GET INDIVIDUAL TEST RUN
        -------------------------------------------- */

        if (filters.runId) {
          const row = await read(
            query
              .eq("id", filters.runId)
              .maybeSingle()
          );

          if (!row) {
            throw new TestRunError(
              404,
              "TEST_RUN_NOT_FOUND",
              "Test run not found for this administrator."
            );
          }

          if (row.id !== filters.runId) {
            throw unavailable();
          }

          return reply(200, {
            ok: true,

            success: true,

            readOnly: true,

            run: safeRun(row, admin.id)
          });
        }

        /* --------------------------------------------
           GET TEST RUN LIST
        -------------------------------------------- */

        query = query
          .order("id", {
            ascending: true
          })
          .limit(filters.limit + 1);

        if (filters.status) {
          query = query.eq(
            "status",
            filters.status
          );
        }

        if (filters.after) {
          query = query.gt(
            "id",
            filters.after
          );
        }

        const rows = await read(query);

        if (
          !Array.isArray(rows) ||
          rows.length > filters.limit + 1
        ) {
          throw unavailable();
        }

        let previous = filters.after;

        const safeRows = rows.map(row => {
          const value = safeRun(
            row,
            admin.id
          );

          if (
            (
              previous &&
              value.id <= previous
            ) ||
            (
              filters.status &&
              value.status !== filters.status
            )
          ) {
            throw unavailable();
          }

          previous = value.id;

          return value;
        });

        const hasMore =
          safeRows.length > filters.limit;

        const page =
          safeRows.slice(0, filters.limit);

        return reply(200, {
          ok: true,

          success: true,

          readOnly: true,

          filters,

          rows: page,

          pagination: {
            limit: filters.limit,

            hasMore,

            nextCursor:
              hasMore
                ? page.at(-1).id
                : null
          },

          order:
            "id_ascending_not_chronological",

          scope:
            "requesting_administrator_history"
        });
      }

      /* ----------------------------------------------
         EXECUTE FINANCIAL MODEL
      ---------------------------------------------- */

      ownOrigin(req, env);

      if (
        Object.keys(req.query || {}).length
      ) {
        throw invalid();
      }

      const parsed = parseBody(req);

      requestId = parsed.requestId;

      /* ----------------------------------------------
         CHECK EXISTING REQUEST
      ---------------------------------------------- */

      const previous = await read(
        client
          .from(TABLE)
          .select(COLUMNS)
          .eq("id", requestId)
          .eq(
            "requested_by_auth_user_id",
            admin.id
          )
          .maybeSingle()
      );

      if (previous) {
        if (
          previous.id !== requestId ||
          previous.results?.fixtureDigest !== parsed.digest
        ) {
          throw conflict();
        }

        const run = safeRun(
          previous,
          admin.id
        );

        if (!run.evidenceAvailable) {
          throw conflict();
        }

        return reply(200, {
          ok: true,

          success: true,

          duplicate: true,

          saved: true,

          run
        });
      }

      /* ----------------------------------------------
         CALCULATE MODEL RESULTS
      ---------------------------------------------- */

      const startedAt =
        new Date(now()).toISOString();

      const model =
        runModel(parsed.fixture);

      const evidence =
        evidenceFor(
          model,
          parsed.digest
        );

      const finishedAt =
        new Date(now()).toISOString();

      if (finishedAt < startedAt) {
        throw unavailable();
      }

      /* ----------------------------------------------
         SAVE FINANCIAL TEST EVIDENCE
      ---------------------------------------------- */

      const row = {
        id: requestId,

        requested_by_auth_user_id:
          admin.id,

        sandbox_project_reference:
          MODEL_REFERENCE,

        stripe_mode: "test",

        status:
          model.status === "PASS"
            ? "passed"
            : "failed",

        source_version:
          SOURCE,

        results:
          evidence,

        started_at:
          startedAt,

        finished_at:
          finishedAt
      };

      const inserted = await bounded(
        client
          .from(TABLE)
          .insert(row)
          .select(COLUMNS)
          .maybeSingle()
          .abortSignal(
            AbortSignal.timeout(timeoutMs)
          )
      );

      /* ----------------------------------------------
         CONCURRENT REQUEST PROTECTION
      ---------------------------------------------- */

      if (inserted?.error?.code === "23505") {
        const concurrent = await read(
          client
            .from(TABLE)
            .select(COLUMNS)
            .eq("id", requestId)
            .eq(
              "requested_by_auth_user_id",
              admin.id
            )
            .maybeSingle()
        );

        if (
          !concurrent ||
          concurrent.id !== requestId ||
          concurrent.results?.fixtureDigest !== parsed.digest
        ) {
          throw conflict();
        }

        const run = safeRun(
          concurrent,
          admin.id
        );

        if (!run.evidenceAvailable) {
          throw conflict();
        }

        return reply(200, {
          ok: true,

          success: true,

          duplicate: true,

          saved: true,

          run
        });
      }

      if (
        inserted?.error ||
        inserted?.data?.id !== requestId ||
        inserted.data.results?.fixtureDigest !== parsed.digest
      ) {
        throw unavailable();
      }

      /* ----------------------------------------------
         SUCCESS RESPONSE
      ---------------------------------------------- */

      return reply(201, {
        ok: true,

        success: true,

        duplicate: false,

        saved: true,

        run: safeRun(
          inserted.data,
          admin.id
        )
      });

    } catch (error) {
      /* ----------------------------------------------
         ERROR RESPONSE
      ---------------------------------------------- */

      const safe =
        error instanceof FinancialSandboxError

          ? new TestRunError(
              400,
              error.code,
              "The model fixture was rejected. " +
              "Use documented model fields and sim_ identifiers."
            )

          : error instanceof TestRunError ||
            error instanceof AdminAuthError

            ? error

            : unavailable();

      if (safe.status === 401) {
        res.setHeader(
          "WWW-Authenticate",
          "Bearer"
        );
      }

      return reply(safe.status, {
        ok: false,

        success: false,

        code: safe.code,

        message: safe.message,

        ...(requestId
          ? {
              requestId,

              lookupBeforeRetry: true
            }
          : {})
      });
    }
  };
}

/* ======================================================
   EXPORT
====================================================== */

export default createFinancialTestRunsHandler();