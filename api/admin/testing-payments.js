// api/admin/testing-payments.js

// ============================================================
// CARD LEO REWARDS
// ADMINISTRATIVE PAYMENT TESTING API
// ============================================================
//
// Regular Membership
// $25 activation
// $20 first month
// $45 initial membership payment
// $20 recurring monthly payment
//
// Founder Membership
// $1,000 lifetime membership
//
// Financial simulations only.
// No live Stripe charges.
// No live payout execution.
//
// ============================================================

import {
  createHash
} from "node:crypto";

import {
  authenticateTestingAdmin,
  AdminAuthError
} from "../../lib/admin-auth.js";

import {
  getTestingConfiguration,
  TestingConfigurationError
} from "../../lib/testing-config.js";

import {
  TestingMemberError
} from "../../lib/testing-members.js";

import {
  createFinancialSandbox,
  FinancialSandboxError
} from "../../lib/financial-sandbox.js";

import {
  createTestingPaymentsService,
  TestingPaymentError
} from "../../lib/testing-payments.js";

import {
  PROGRAM_RULES
} from "../../lib/program-rules.js";

import {
  adminRateLimit
} from "../../lib/rate-limit.js";

// ============================================================
// CONSTANTS
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const PERIOD =
  /^20\d{2}-(0[1-9]|1[0-2])$/;

const LIMIT = 500;

// ============================================================
// SUPPORTED ADMINISTRATIVE PAYMENT ACTIONS
// ============================================================

const schema = {

  enrollment_payment: [
    "memberId"
  ],

  monthly_payment: [
    "memberId",
    "period"
  ],

  founder_payment: [
    "memberId"
  ],

  failed_payment: [
    "memberId",
    "period"
  ],

  reactivation: [
    "memberId"
  ],

  advance_clock: [
    "at"
  ],

  payout_check: [
    "awardId"
  ],

  payout_simulation: [
    "awardId"
  ],

  pool_close: [
    "periodStart",
    "periodEnd"
  ]

};

const actions =
  Object.keys(schema);

// ============================================================
// ERROR HANDLING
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
    "Retry with the same request identifier."
  );

}

// ============================================================
// VALIDATE ALLOWED REQUEST FIELDS
// ============================================================

function fields(value, allowed) {

  if (

    !value ||

    typeof value !== "object" ||

    Array.isArray(value) ||

    Object.keys(value).some(
      key => !allowed.includes(key)
    )

  ) {

    invalid();

  }

}

// ============================================================
// UUID VALIDATION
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
// CONVERT TESTING IDENTIFIERS TO SANDBOX IDENTIFIERS
// ============================================================

const sim = value =>
  "sim_" + uuid(value);

// ============================================================
// DETERMINISTIC EVENT SEQUENCE KEY
// ============================================================

function sequenceKey(
  scenarioId,
  sequence
) {

  const h = createHash("sha256")

    .update(

      "cardleo-testing-payment:" +

      scenarioId +

      ":" +

      sequence

    )

    .digest("hex");

  return [

    h.slice(0, 8),

    h.slice(8, 12),

    "5" + h.slice(13, 16),

    "a" + h.slice(17, 20),

    h.slice(20, 32)

  ].join("-");

}

// ============================================================
// READ AND VALIDATE REQUEST BODY
// ============================================================

function readBody(req) {

  const type =
    req.headers?.["content-type"];

  if (

    typeof type !== "string" ||

    !/^application\/json(?:\s*;|$)/i.test(type)

  ) {

    fail(
      415,
      "TESTING_JSON_REQUIRED",
      "Send application/json."
    );

  }

  let b = req.body;

  try {

    if (Buffer.isBuffer(b)) {

      b = b.toString("utf8");

    }

    if (typeof b === "string") {

      if (Buffer.byteLength(b) > 8192) {

        invalid();

      }

      b = JSON.parse(b);

    }

    if (

      Buffer.byteLength(
        JSON.stringify(b)
      ) > 8192

    ) {

      invalid();

    }

  } catch {

    invalid();

  }

  // ==========================================================
  // VALIDATE REQUESTED ACTION
  // ==========================================================

  if (!actions.includes(b?.action)) {

    invalid();

  }

  const keys =
    schema[b.action];

  fields(

    b,

    [

      "scenarioId",

      "requestId",

      "action",

      ...keys

    ]

  );

  const command = {

    action: b.action,

    requestId:
      uuid(b.requestId)

  };

  // ==========================================================
  // VALIDATE ACTION-SPECIFIC INFORMATION
  // ==========================================================

  for (const key of keys) {

    const v = b[key];

    if (

      typeof v !== "string" ||

      !v

    ) {

      invalid();

    }

    if (

      key === "period" &&

      !PERIOD.test(v)

    ) {

      invalid();

    }

    if (

      key === "awardId" &&

      !/^[a-zA-Z0-9:_-]{1,256}$/.test(v)

    ) {

      invalid();

    }

    command[key] =

      key === "memberId" ||
      key === "requestId"

        ? uuid(v)

        : v;

  }

  return {

    scenarioId:
      uuid(b.scenarioId),

    command

  };

}

// ============================================================
// VERIFY TESTING ENVIRONMENT AND REQUEST ORIGIN
// ============================================================

function checkOrigin(req, env) {

  const {
    siteOrigin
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
        "none"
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
// LOAD AND VERIFY ADMINISTRATOR SCENARIO
// ============================================================

async function scenarioFor(
  client,
  admin,
  id,
  writing
) {

  const {
    data,
    error
  } = await client

    .from("clr_testing_scenarios")

    .select("id,status,created_at")

    .eq(
      "id",
      id
    )

    .eq(
      "created_by_auth_user_id",
      admin.userId
    )

    .maybeSingle();

  if (error) {

    unavailable();

  }

  if (!data) {

    fail(
      404,
      "TESTING_SCENARIO_NOT_FOUND",
      "Test scenario not found."
    );

  }

  if (

    writing &&

    data.status !== "active"

  ) {

    fail(
      409,
      "TESTING_SCENARIO_ARCHIVED",
      "This scenario is archived."
    );

  }

  return data;

}

// ============================================================
// REFERRAL GRAPH ERRORS
// ============================================================

function graphError() {

  fail(
    409,
    "TESTING_REFERRAL_SCOPE_CONFLICT",
    "Invalid test referral graph."
  );

}

// ============================================================
// LOAD TESTING MEMBERS
// ============================================================

async function rosterFor(
  client,
  scenarioId
) {

  const {
    data,
    error
  } = await client

    .from("clr_testing_members")

    .select(
      "signup_id,member:signups(id,email,source,state,signup_page)"
    )

    .eq(
      "scenario_id",
      scenarioId
    )

    .limit(501);

  if (

    error ||

    !Array.isArray(data) ||

    data.length > 500

  ) {

    unavailable();

  }

  const rows = new Map();

  // ==========================================================
  // VERIFY EACH ACCOUNT IS AN ISOLATED TEST ACCOUNT
  // ==========================================================

  for (

    const {
      signup_id,
      member: m
    } of data

  ) {

    if (

      !m ||

      m.id !== signup_id ||

      !UUID.test(m.id) ||

      rows.has(m.id) ||

      m.source !== "testing-center" ||

      m.email !==
        "member-" +
        m.id +
        "@cardleo-test.invalid" ||

      ![
        "signup.html",
        "founders.html"
      ].includes(m.signup_page)

    ) {

      unavailable();

    }

    rows.set(

      m.id,

      {

        id: m.id,

        state: m.state,

        referrerId: null,

        membershipType:

          m.signup_page === "founders.html"

            ? "founder"

            : "regular"

      }

    );

  }

  // ==========================================================
  // LOAD REFERRAL RELATIONSHIPS
  // ==========================================================

  const ids = [
    ...rows.keys()
  ];

  for (

    let i = 0;

    i < ids.length;

    i += 50

  ) {

    const links = await client

      .from("clr_referral_links")

      .select(
        "recruited_signup_id,referrer_signup_id"
      )

      .in(

        "recruited_signup_id",

        ids.slice(
          i,
          i + 50
        )

      );

    if (

      links.error ||

      !Array.isArray(links.data)

    ) {

      unavailable();

    }

    for (const link of links.data) {

      const row = rows.get(
        link.recruited_signup_id
      );

      if (

        !row ||

        row.referrerId ||

        !rows.has(
          link.referrer_signup_id
        )

      ) {

        graphError();

      }

      row.referrerId =
        link.referrer_signup_id;

    }

  }

  return [

    ...rows.values()

  ].sort(

    (a, b) =>
      a.id.localeCompare(b.id)

  );

}

// ============================================================
// LOAD PAYMENT SIMULATION EVENTS
// ============================================================

async function eventsFor(
  client,
  scenarioId
) {

  const {
    data,
    error
  } = await client

    .from("clr_testing_events")

    .select(
      "request_key,event_type,status,input,result"
    )

    .eq(
      "scenario_id",
      scenarioId
    )

    .in(
      "event_type",
      actions
    )

    .limit(LIMIT + 1);

  if (

    error ||

    !Array.isArray(data) ||

    data.length > LIMIT

  ) {

    unavailable();

  }

  // ==========================================================
  // RESTORE ORIGINAL EVENT ORDER
  // ==========================================================

  data.sort(

    (a, b) =>

      a.input?.sequence -

      b.input?.sequence

  );

  const seen = new Set();

  // ==========================================================
  // VERIFY EVENT INTEGRITY
  // ==========================================================

  for (

    const [i, event]
    of data.entries()

  ) {

    const c =
      event.input?.command;

    if (

      !c ||

      event.status !== "succeeded" ||

      event.input.sequence !== i + 1 ||

      event.request_key !==
        sequenceKey(
          scenarioId,
          i + 1
        ) ||

      event.event_type !== c.action ||

      seen.has(c.requestId)

    ) {

      unavailable();

    }

    seen.add(c.requestId);

  }

  return data;

}

// ============================================================
// SYNCHRONIZE MEMBERS AND REFERRAL STRUCTURE
// ============================================================

function syncRoster(
  model,
  known,
  roster
) {

  if (

    !Array.isArray(roster) ||

    roster.length > 500

  ) {

    unavailable();

  }

  const rows = new Map(

    roster.map(

      row => [
        row.id,
        row
      ]

    )

  );

  if (rows.size !== roster.length) {

    graphError();

  }

  const visiting = new Set();

  const done = new Set();

  function visit(id) {

    if (done.has(id)) {

      return;

    }

    if (

      visiting.has(id) ||

      !rows.has(id)

    ) {

      graphError();

    }

    visiting.add(id);

    const r =
      rows.get(id);

    // ========================================================
    // REGISTER SPONSOR FIRST
    // ========================================================

    if (r.referrerId) {

      visit(r.referrerId);

    }

    const memberId =
      sim(id);

    const referrerId =

      r.referrerId

        ? sim(r.referrerId)

        : null;

    const old =
      known.get(id);

    // ========================================================
    // REGISTER NEW TEST MEMBER
    // ========================================================

    if (!old) {

      model.registerMember({

        memberId,

        referrerId,

        state: r.state,

        membershipType:
          r.membershipType

      });

    }

    // ========================================================
    // PREVENT MEMBERSHIP IDENTITY CHANGES
    // ========================================================

    else if (

      old.state !== r.state ||

      old.membershipType !==
        r.membershipType ||

      (

        old.referrerId &&

        old.referrerId !==
          r.referrerId

      )

    ) {

      fail(
        409,
        "TESTING_MEMBER_CONFLICT",
        "Simulated member identity changed."
      );

    }

    // ========================================================
    // LINK NEW REFERRAL RELATIONSHIP
    // ========================================================

    else if (

      !old.referrerId &&

      referrerId

    ) {

      model.linkReferral({

        memberId,

        referrerId

      });

    }

    known.set(
      id,
      r
    );

    visiting.delete(id);

    done.add(id);

  }

  for (const id of rows.keys()) {

    visit(id);

  }

}

// ============================================================
// LEGACY SCENARIO SUPPORT
//
// Preserves previous $25 enrollment simulations.
//
// New regular enrollment payments inside older scenarios
// receive the updated $45 payment structure.
// ============================================================

function legacyModel(options) {

  const m =
    createFinancialSandbox(options);

  const record = (

    base,

    kind,

    amountCents,

    periods = []

  ) =>

    m.recordPayment({

      ...base,

      kind,

      amountCents,

      currency:
        PROGRAM_RULES.currency,

      periods

    });

  const monthly =
    PROGRAM_RULES.regular.monthlyCents;

  return {

    ...m,

    advanceTime:
      m.advanceTo,

    checkPayout:
      m.payoutEligibility,

    simulateFailedPayment:
      m.recordFailedMonthly,

    // ========================================================
    // HISTORICAL $25 ACTIVATION
    // ========================================================

    legacyEnrollment: base =>

      record(

        base,

        "enrollment",

        2500

      ),

    // ========================================================
    // UPDATED $45 ENROLLMENT
    // ========================================================

    simulateEnrollment(base) {

      const member =
        m.getMember(base.memberId);

      const service =
        createTestingPaymentsService({

          startAt:
            m.getSnapshot().now

        });

      service.registerMember({

        memberId:
          base.memberId,

        state:
          member.state,

        membershipType:
          member.membershipType

      });

      const receipt =
        service.simulateEnrollment(base);

      // $25 activation component

      record(

        base,

        "enrollment",

        receipt.activationCents

      );

      // $20 first-month component

      record(

        {

          ...base,

          paymentId:
            "sim_first_" +
            base.paymentId

        },

        "monthly",

        receipt.firstMonthCents,

        receipt.periods

      );

      return receipt;

    },

    // ========================================================
    // MONTHLY MEMBERSHIP
    // ========================================================

    simulateMonthlyPayment: ({

      period,

      ...base

    }) =>

      record(

        base,

        "monthly",

        monthly,

        [period]

      ),

    // ========================================================
    // FOUNDER MEMBERSHIP
    // ========================================================

    simulateFounderPayment: base =>

      record(

        base,

        "founder",

        PROGRAM_RULES.founder.purchaseCents

      ),

    // ========================================================
    // MEMBERSHIP REACTIVATION
    // ========================================================

    simulateReactivation(base) {

      const periods =
        m.getMember(
          base.memberId
        ).missedPeriods;

      if (!periods.length) {

        fail(
          409,
          "NO_MISSED_PAYMENTS",
          "No missed simulated payments."
        );

      }

      return record(

        base,

        "arrears",

        periods.length * monthly,

        periods

      );

    }

  };

}

// ============================================================
// EXECUTE SIMULATED PAYMENT COMMAND
// ============================================================

function execute(
  m,
  c,
  legacy = false
) {

  const requestId =
    sim(c.requestId);

  const awardId =
    c.awardId;

  // ==========================================================
  // NON-MEMBER PAYMENT OPERATIONS
  // ==========================================================

  switch (c.action) {

    // ADVANCE SIMULATION CLOCK

    case "advance_clock":

      return m.advanceTime({

        at: c.at

      });

    // CHECK PAYOUT ELIGIBILITY

    case "payout_check":

      return m.checkPayout({

        awardId

      });

    // SIMULATE PAYOUT

    case "payout_simulation":

      return m.simulatePayout({

        requestId,

        awardId

      });

    // SIMULATE FOUNDER POOL DISTRIBUTION

    case "pool_close":

      return m.simulatePoolDistribution({

        distributionId:
          requestId,

        periodStart:
          c.periodStart,

        periodEnd:
          c.periodEnd

      });

  }

  // ==========================================================
  // MEMBER PAYMENT OPERATIONS
  // ==========================================================

  const memberId =
    sim(c.memberId);

  const base = {

    memberId,

    paymentId:
      requestId

  };

  switch (c.action) {

    // ========================================================
    // $45 INITIAL MEMBERSHIP PAYMENT
    //
    // $25 activation
    // $20 first month
    // ========================================================

    case "enrollment_payment":

      return legacy

        ? m.legacyEnrollment(base)

        : m.simulateEnrollment(base);

    // ========================================================
    // $20 RECURRING MONTHLY PAYMENT
    // ========================================================

    case "monthly_payment":

      return m.simulateMonthlyPayment({

        ...base,

        period:
          c.period

      });

    // ========================================================
    // $1,000 FOUNDER PAYMENT
    // ========================================================

    case "founder_payment":

      return m.simulateFounderPayment(
        base
      );

    // ========================================================
    // FAILED MONTHLY PAYMENT
    // ========================================================

    case "failed_payment":

      return m.simulateFailedPayment({

        memberId,

        period:
          c.period

      });

    // ========================================================
    // REACTIVATION PAYMENT
    // ========================================================

    case "reactivation":

      return m.simulateReactivation(
        base
      );

    default:

      invalid();

  }

}

// ============================================================
// IDENTIFY HISTORICAL ENROLLMENT EVENTS
// ============================================================

function isLegacy(event) {

  if (

    event.input.command.action !==
      "enrollment_payment"

  ) {

    return false;

  }

  // Version 2 uses the $45 initial membership.

  if (

    event.input.billingVersion === 2

  ) {

    return false;

  }

  // Historical enrollment must match the old $25 value.

  if (

    event.input.billingVersion !==
      undefined ||

    event.result?.amountCents !== 2500

  ) {

    unavailable();

  }

  return true;

}

// ============================================================
// REPLAY SCENARIO PAYMENTS
//
// Used by the administrative testing system and
// simulated member account profiles.
// ============================================================

export function replayScenarioPayments(

  scenario,

  events,

  roster

) {

  const startAt =

    new Date(
      scenario.created_at
    ).toISOString();

  // ==========================================================
  // FINANCIAL SIMULATION POLICY
  // ==========================================================

  const options = {

    startAt,

    policy: {

      qualification:
        "first_monthly_payment",

      holdStart:
        "award_created_at",

      poolSplit:
        "equal_all_eligible_founders",

      poolAnchor:

        startAt.slice(0, 7) +

        "-01T00:00:00.000Z"

    }

  };

  // ==========================================================
  // SELECT CURRENT OR HISTORICAL PAYMENT MODEL
  // ==========================================================

  const model =

    events.some(isLegacy)

      ? legacyModel(options)

      : createTestingPaymentsService(
          options
        );

  const known =
    new Map();

  // ==========================================================
  // REPLAY SAVED FINANCIAL EVENTS
  // ==========================================================

  for (const event of events) {

    syncRoster(

      model,

      known,

      event.input.roster

    );

    execute(

      model,

      event.input.command,

      isLegacy(event)

    );

  }

  // ==========================================================
  // SYNCHRONIZE CURRENT TEST MEMBERS
  // ==========================================================

  syncRoster(

    model,

    known,

    roster

  );

  return model;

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
// CREATE TESTING PAYMENT API HANDLER
// ============================================================

export function createTestingPaymentsHandler({

  authenticate =
    authenticateTestingAdmin,

  rateLimit =
    adminRateLimit,

  env =
    process.env,

  allowedActions =
    actions

} = {}) {

  return async function handler(
    req,
    res
  ) {

    // ========================================================
    // RESPONSE SECURITY HEADERS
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
      // REQUEST METHOD
      // ======================================================

      if (

        ![
          "GET",
          "POST"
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
      // ADMINISTRATIVE RATE LIMITING
      // ======================================================

      if (

        (
          await rateLimit(req, res)
        )?.allowed === false

      ) {

        fail(
          429,
          "TESTING_RATE_LIMITED",
          "Please try again shortly."
        );

      }

      // ======================================================
      // VERIFY TESTING ENVIRONMENT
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

        client

      } = await authenticate(req);

      // ======================================================
      // READ COMMAND
      // ======================================================

      const input =

        req.method === "POST"

          ? readBody(req)

          : null;

      const command =
        input?.command;

      if (

        command &&

        !allowedActions.includes(
          command.action
        )

      ) {

        invalid();

      }

      const query =
        req.query ?? {};

      if (!input) {

        fields(

          query,

          [

            "scenarioId",

            "memberId"

          ]

        );

      }

      // ======================================================
      // DETERMINE SCENARIO
      // ======================================================

      const scenarioId =

        input

          ? input.scenarioId

          : uuid(query.scenarioId);

      const scenario =

        await scenarioFor(

          client,

          admin,

          scenarioId,

          Boolean(input)

        );

      // ======================================================
      // LOAD PAYMENT HISTORY AND MEMBERS
      // ======================================================

      const [

        events,

        roster

      ] = await Promise.all([

        eventsFor(

          client,

          scenarioId

        ),

        rosterFor(

          client,

          scenarioId

        )

      ]);

      // ======================================================
      // VERIFY MEMBER BELONGS TO THIS SCENARIO
      // ======================================================

      const memberId =

        input

          ? command.memberId

          : query.memberId === undefined

            ? null

            : uuid(query.memberId);

      if (

        memberId &&

        !roster.some(

          row =>
            row.id === memberId

        )

      ) {

        fail(
          404,
          "TESTING_MEMBER_NOT_FOUND",
          "Test member not found."
        );

      }

      // ======================================================
      // REBUILD FINANCIAL MODEL
      // ======================================================

      const model =

        replayScenarioPayments(

          scenario,

          events,

          roster

        );

      // ======================================================
      // SUCCESS RESPONSE
      // ======================================================

      const respond = extra =>

        send(

          res,

          200,

          {

            success: true,

            ok: true,

            simulated: true,

            scenarioId,

            snapshot:
              model.getSnapshot(),

            ...extra

          }

        );

      // ======================================================
      // GET SCENARIO OR MEMBER PROFILE
      // ======================================================

      if (!input) {

        return respond(

          memberId

            ? {

                profile:

                  model.getMemberProfile({

                    memberId:
                      sim(memberId)

                  })

              }

            : {}

        );

      }

      // ======================================================
      // DUPLICATE REQUEST PROTECTION
      // ======================================================

      const prior = events.find(

        event =>

          event.input.command.requestId ===
            command.requestId

      );

      if (prior) {

        const saved =
          prior.input.command;

        // Compare values independently of JSON key order.

        if (

          Object.keys(saved).length !==
            Object.keys(command).length ||

          Object.keys(command).some(

            key =>

              saved[key] !== command[key]

          )

        ) {

          fail(
            409,
            "TESTING_REQUEST_CONFLICT",
            "Request ID already used for another action."
          );

        }

        return respond({

          duplicate: true,

          result:
            prior.result

        });

      }

      // ======================================================
      // MAXIMUM SIMULATION EVENTS
      // ======================================================

      if (events.length >= LIMIT) {

        fail(
          409,
          "TESTING_EVENT_LIMIT",
          "Start another scenario after 500 simulated events."
        );

      }

      // ======================================================
      // EXECUTE FINANCIAL COMMAND
      // ======================================================

      const result = execute(

        model,

        command

      );

      const sequence =
        events.length + 1;

      // ======================================================
      // SAVE SIMULATION EVENT
      //
      // billingVersion 2 identifies the updated
      // $45 combined membership structure.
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

            billingVersion: 2

          },

          result,

          finished_at:
            new Date().toISOString()

        })

        .select("id")

        .single();

      // ======================================================
      // CONCURRENT REQUEST PROTECTION
      // ======================================================

      if (

        saved.error?.code === "23505"

      ) {

        fail(
          409,
          "TESTING_PAYMENT_RETRY",
          "Retry with the same request identifier."
        );

      }

      if (

        saved.error ||

        !saved.data

      ) {

        unavailable();

      }

      // ======================================================
      // RETURN UPDATED FINANCIAL SIMULATION
      // ======================================================

      return respond({

        duplicate: false,

        result

      });

    } catch (cause) {

      // ======================================================
      // KNOWN APPLICATION ERRORS
      // ======================================================

      const known = [

        TestingMemberError,

        AdminAuthError,

        TestingConfigurationError,

        FinancialSandboxError,

        TestingPaymentError

      ].some(

        Type =>
          cause instanceof Type

      );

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

      // ======================================================
      // SAFE ERROR RESPONSE
      // ======================================================

      return send(

        res,

        status,

        {

          success: false,

          ok: false,

          code:

            known

              ? cause.code

              : "TESTING_PAYMENT_UNAVAILABLE",

          message:

            known

              ? cause.message

              : "Retry with the same request identifier."

        }

      );

    }

  };

}

// ============================================================
// DEFAULT VERCEL API EXPORT
// ============================================================

export default createTestingPaymentsHandler();