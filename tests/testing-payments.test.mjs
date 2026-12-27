// tests/testing-payments.test.mjs

// ============================================================
// CARD LEO REWARDS
// FILE 15 — FINANCIAL PAYMENT VERIFICATION
// ============================================================
//
// Run:
//
// node --test tests/testing-payments.test.mjs
//
// Uses actual payment testing handlers with an isolated,
// in-memory database fixture.
//
// Regular membership:
// $25 activation
// $20 first month
// $45 total initial membership
// $20 recurring monthly membership
//
// Founder membership:
// $1,000 lifetime membership
//
// No real payments or database writes.
//
// ============================================================

import test from "node:test";

import assert from "node:assert/strict";

import {
  createTestingPaymentsHandler
} from "../api/admin/testing-payments.js";

import {
  createTestingMembershipsHandler
} from "../api/admin/testing-memberships.js";

import {
  createTestingPayoutsHandler
} from "../api/admin/testing-payouts.js";

// ============================================================
// TEST CONFIGURATION
// ============================================================

const id = n =>

  "00000000-0000-4000-8000-" +

  String(n).padStart(12, "0");

const scenarioId = id(900);

const owner = id(901);

const origin =
  "https://stage.example.invalid";

const project =
  "aaaaaaaaaaaaaaaaaaaa";

// ============================================================
// ISOLATED TESTING ENVIRONMENT
// ============================================================

const env = {

  CARDLEO_TESTING_ENABLED:
    "true",

  CARDLEO_TEST_SUPABASE_PROJECT_REF:
    project,

  CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF:
    "bbbbbbbbbbbbbbbbbbbb",

  SUPABASE_URL:
    "https://" + project + ".supabase.co",

  SUPABASE_SERVICE_ROLE_KEY:
    "fixture",

  CARDLEO_TEST_SITE_URL:
    origin,

  CARDLEO_SITE_URL:
    origin

};

// ============================================================
// CREATE SIMULATED MEMBERS
// ============================================================

const member = (

  n,

  sponsor = null,

  kind = "regular",

  state = "FL"

) => ({

  n,

  sponsor,

  kind,

  state

});

const founder = (

  n,

  state

) =>

  member(

    n,

    null,

    "founder",

    state

  );

// ============================================================
// CREATE ISOLATED DATABASE FIXTURE
// ============================================================

function fixture(

  roster = [

    member(1),

    member(2, 1),

    member(3, 2)

  ]

) {

  const events = [];

  const scenario = {

    id:
      scenarioId,

    status:
      "active",

    created_by_auth_user_id:
      owner,

    created_at:
      "2026-01-10T00:00:00.000Z"

  };

  // ==========================================================
  // SIMULATED SUPABASE TABLES
  // ==========================================================

  const tables = {

    clr_testing_scenarios: [

      scenario

    ],

    clr_testing_members:

      roster.map(r => ({

        scenario_id:
          scenarioId,

        signup_id:
          id(r.n),

        member: {

          id:
            id(r.n),

          email:

            "member-" +

            id(r.n) +

            "@cardleo-test.invalid",

          source:
            "testing-center",

          state:
            r.state,

          signup_page:

            r.kind === "founder"

              ? "founders.html"

              : "signup.html"

        }

      })),

    clr_referral_links:

      roster

        .filter(

          r => r.sponsor !== null

        )

        .map(r => ({

          recruited_signup_id:
            id(r.n),

          referrer_signup_id:
            id(r.sponsor)

        })),

    clr_testing_events:
      events

  };

  let next = 1000;

  let failInsert = false;

  // ==========================================================
  // MOCK SUPABASE QUERY BUILDER
  // ==========================================================

  class Query {

    constructor(table) {

      assert.ok(

        Object.hasOwn(tables, table),

        "Unexpected table: " + table

      );

      this.rows =
        tables[table];

      this.filters = [];

    }

    // ========================================================
    // SELECT
    // ========================================================

    select() {

      return this;

    }

    // ========================================================
    // EQUALITY FILTER
    // ========================================================

    eq(k, v) {

      this.filters.push(

        r => r[k] === v

      );

      return this;

    }

    // ========================================================
    // IN FILTER
    // ========================================================

    in(k, values) {

      this.filters.push(

        r => values.includes(r[k])

      );

      return this;

    }

    // ========================================================
    // QUERY LIMIT
    // ========================================================

    limit(n) {

      this.max = n;

      return this;

    }

    // ========================================================
    // SINGLE RECORD
    // ========================================================

    maybeSingle() {

      this.one = true;

      return this;

    }

    single() {

      return this.maybeSingle();

    }

    // ========================================================
    // INSERT SIMULATION EVENT
    // ========================================================

    insert(value) {

      assert.equal(

        this.rows,

        events

      );

      this.pending =
        structuredClone(value);

      return this;

    }

    // ========================================================
    // EXECUTE SIMULATED QUERY
    // ========================================================

    execute() {

      const p =
        this.pending;

      if (p) {

        // Simulate database failure.

        if (failInsert) {

          failInsert = false;

          return {

            error: {

              code: "FIXTURE_FAILURE"

            }

          };

        }

        // Simulate unique event constraint.

        if (

          events.some(

            r =>

              r.scenario_id ===
                p.scenario_id &&

              r.request_key ===
                p.request_key

          )

        ) {

          return {

            error: {

              code: "23505"

            }

          };

        }

        const data = {

          ...p,

          id:
            id(5000 + events.length)

        };

        events.push(

          structuredClone(data)

        );

        return {

          data

        };

      }

      // ======================================================
      // FILTER EXISTING RECORDS
      // ======================================================

      const rows =

        this.rows

          .filter(

            r => this.filters.every(

              fn => fn(r)

            )

          )

          .slice(

            0,

            this.max

          );

      return {

        data: structuredClone(

          this.one

            ? rows[0] ?? null

            : rows

        )

      };

    }

    // ========================================================
    // PROMISE SUPPORT
    // ========================================================

    then(resolve, reject) {

      return Promise.resolve()

        .then(

          () => this.execute()

        )

        .then(

          resolve,

          reject

        );

    }

  }

  // ==========================================================
  // SIMULATED DATABASE CLIENT
  // ==========================================================

  const client = {

    from: table =>

      new Query(table)

  };

  // ==========================================================
  // MOCK AUTHENTICATED ADMINISTRATOR
  // ==========================================================

  const options = {

    env,

    authenticate: async () => ({

      admin: {

        userId:
          owner

      },

      client

    }),

    rateLimit: () => ({

      allowed: true

    })

  };

  // ==========================================================
  // ACTUAL ADMINISTRATIVE API HANDLERS
  // ==========================================================

  const payments =

    createTestingPaymentsHandler(

      options

    );

  const memberships =

    createTestingMembershipsHandler(

      options

    );

  const payouts =

    createTestingPayoutsHandler(

      options

    );

  // ==========================================================
  // SIMULATED HTTP REQUEST
  // ==========================================================

  async function request(

    handler,

    method,

    body,

    query = {}

  ) {

    const res = {

      setHeader() {},

      end(value) {

        this.body =
          JSON.parse(value);

      }

    };

    await handler(

      {

        method,

        body,

        query,

        headers: {

          origin,

          "content-type":
            "application/json"

        }

      },

      res

    );

    return res;

  }

  // ==========================================================
  // EXECUTE ADMINISTRATIVE COMMAND
  // ==========================================================

  function command(

    action,

    fields = {},

    handler = payments

  ) {

    return request(

      handler,

      "POST",

      {

        scenarioId,

        action,

        requestId:
          id(next++),

        ...fields

      }

    );

  }

  // ==========================================================
  // VERIFY SUCCESSFUL RESPONSE
  // ==========================================================

  function success(res) {

    assert.equal(

      res.statusCode,

      200,

      JSON.stringify(res.body)

    );

    assert.equal(

      res.body.simulated,

      true

    );

    for (const key of [

      "productionVerified",

      "providerVerified",

      "databaseVerified"

    ]) {

      assert.equal(

        res.body.snapshot[key],

        false

      );

    }

    return res.body;

  }

  // ==========================================================
  // EXECUTE SUCCESSFUL COMMAND
  // ==========================================================

  async function run(...args) {

    return success(

      await command(...args)

    );

  }

  // ==========================================================
  // READ SCENARIO OR MEMBER PROFILE
  // ==========================================================

  async function read(

    n,

    handler = payments

  ) {

    return success(

      await request(

        handler,

        "GET",

        null,

        {

          scenarioId,

          ...(

            n === undefined

              ? {}

              : {

                  memberId:
                    id(n)

                }

          )

        }

      )

    );

  }

  // ==========================================================
  // VERIFY REJECTED COMMAND
  //
  // A rejected request must not create a financial event.
  // ==========================================================

  async function reject(

    code,

    ...args

  ) {

    const count =
      events.length;

    const res =
      await command(...args);

    assert.ok(

      res.statusCode >= 400

    );

    assert.equal(

      res.body.code,

      code

    );

    assert.equal(

      events.length,

      count

    );

  }

  // ==========================================================
  // ACTIVATE REGULAR MEMBERSHIP
  //
  // ONE COMMAND
  //
  // $25 activation
  // $20 first month
  // $45 total
  // ==========================================================

  const activate = n =>

    run(

      "enrollment_payment",

      {

        memberId:
          id(n)

      }

    );

  // ==========================================================
  // PURCHASE FOUNDER MEMBERSHIP
  // ==========================================================

  const buy = n =>

    run(

      "founder_payment",

      {

        memberId:
          id(n)

      }

    );

  // ==========================================================
  // ADVANCE TESTING CLOCK
  // ==========================================================

  const advance = (

    at,

    handler

  ) =>

    run(

      "advance_clock",

      {

        at

      },

      handler

    );

  // ==========================================================
  // PUBLIC TEST FIXTURE
  // ==========================================================

  return {

    events,

    scenario,

    command,

    run,

    read,

    reject,

    activate,

    buy,

    advance,

    memberships,

    payouts,

    failNextInsert() {

      failInsert = true;

    }

  };

}

// ============================================================
// TEST 1
// $45 INITIAL MEMBERSHIP PAYMENT
// ============================================================

test(

  "$45 signup records one receipt and activates benefits",

  async () => {

    const f = fixture();

    const {

      result: r,

      snapshot

    } = await f.activate(1);

    const t =
      snapshot.totals;

    // Payment type.

    assert.equal(

      r.kind,

      "initial_membership"

    );

    assert.equal(

      r.currency,

      "usd"

    );

    // Combined initial payment.

    assert.equal(

      r.amountCents,

      4500

    );

    // Activation component.

    assert.equal(

      r.activationCents,

      2500

    );

    // First monthly component.

    assert.equal(

      r.firstMonthCents,

      2000

    );

    // First membership month.

    assert.deepEqual(

      r.periods,

      ["2026-01"]

    );

    // Next renewal.

    assert.equal(

      r.nextBillingDate,

      "2026-02-10"

    );

    // One combined payment.

    assert.equal(

      t.paymentCount,

      1

    );

    assert.equal(

      t.modelCashCents,

      4500

    );

    assert.equal(

      t.enrollmentCollectedCents,

      2500

    );

    assert.equal(

      t.monthlyCollectedCents,

      2000

    );

    assert.equal(

      t.companyAllocatedCents,

      1000

    );

    assert.equal(

      t.poolContributedCents,

      200

    );

    // No eligible sponsor exists for this member.

    assert.equal(

      t.unallocatedReferralCents,

      800

    );

    assert.equal(

      snapshot.awards.length,

      0

    );

    // One saved event.

    assert.equal(

      f.events.length,

      1

    );

    assert.equal(

      f.events[0].input.billingVersion,

      2

    );

    // Verify active membership.

    const {

      membership,

      profile

    } = await f.read(

      1,

      f.memberships

    );

    assert.equal(

      membership.membershipStatus,

      "active"

    );

    assert.equal(

      membership.benefitsActive,

      true

    );

    // Verify one payment receipt.

    assert.deepEqual(

      profile.payments,

      [r]

    );

  }

);

// ============================================================
// TEST 2
// REFERRAL AND FOUNDER POOL ALLOCATION
// ============================================================

test(

  "only the $20 portion funds the two referral levels and pool",

  async () => {

    const f = fixture();

    // Member A.

    await f.activate(1);

    // Member B referred by Member A.

    const before = (

      await f.activate(2)

    ).snapshot;

    // Member C referred by Member B.

    const after = (

      await f.activate(3)

    ).snapshot;

    const delta = key =>

      after.totals[key] -

      before.totals[key];

    assert.equal(

      delta("modelCashCents"),

      4500

    );

    assert.equal(

      delta("monthlyCollectedCents"),

      2000

    );

    assert.equal(

      delta("enrollmentCollectedCents"),

      2500

    );

    assert.equal(

      delta("companyAllocatedCents"),

      1000

    );

    assert.equal(

      delta("poolContributedCents"),

      200

    );

    assert.equal(

      delta("unallocatedReferralCents"),

      0

    );

    const awards =

      after.awards.slice(

        before.awards.length

      );

    // Verify both referral recipients and amounts.

    assert.deepEqual(

      awards.map(

        a => [

          a.kind,

          a.memberId,

          a.amountCents

        ]

      ),

      [

        [

          "direct",

          "sim_" + id(2),

          700

        ],

        [

          "second_level",

          "sim_" + id(1),

          100

        ]

      ]

    );

    // Confirm the $20 monthly membership reconciles.

    assert.equal(

      delta("companyAllocatedCents") +

      delta("poolContributedCents") +

      awards.reduce(

        (sum, a) =>

          sum + a.amountCents,

        0

      ),

      2000

    );

    // Member A earns $7 direct and $1 second level.

    assert.equal(

      (await f.read(1))

        .profile

        .earnings

        .lifetimeCents,

      800

    );

    // Member B earns $7 direct.

    assert.equal(

      (await f.read(2))

        .profile

        .earnings

        .lifetimeCents,

      700

    );

    assert.equal(

      (

        await f.read(

          3,

          f.memberships

        )

      ).membership.membershipStatus,

      "active"

    );

  }

);

// ============================================================
// TEST 3
// DUPLICATE SIGNUP AND REQUEST CONFLICT PROTECTION
// ============================================================

test(

  "signup retries survive JSON key reordering and reject conflicts",

  async () => {

    const f = fixture();

    const args = {

      memberId:
        id(1),

      requestId:
        id(790)

    };

    const first = await f.run(

      "enrollment_payment",

      args

    );

    // Simulate database JSON key reordering.

    const input =
      f.events[0].input;

    input.command =

      Object.fromEntries(

        Object.entries(
          input.command
        ).reverse()

      );

    const retry = await f.run(

      "enrollment_payment",

      args

    );

    assert.equal(

      retry.duplicate,

      true

    );

    assert.deepEqual(

      retry.result,

      first.result

    );

    assert.deepEqual(

      retry.snapshot,

      first.snapshot

    );

    // Same request ID with another member.

    await f.reject(

      "TESTING_REQUEST_CONFLICT",

      "enrollment_payment",

      {

        ...args,

        memberId:
          id(2)

      }

    );

    // Another initial payment for an activated member.

    await f.reject(

      "INVALID_ENROLLMENT_PAYMENT",

      "enrollment_payment",

      {

        memberId:
          id(1)

      }

    );

    // Prevent charging January again.

    await f.reject(

      "PERIOD_ALREADY_PAID",

      "monthly_payment",

      {

        memberId:
          id(1),

        period:
          "2026-01"

      }

    );

    assert.equal(

      f.events.length,

      1

    );

  }

);

// ============================================================
// TEST 4
// $20 MONTHLY RENEWAL
// ============================================================

test(

  "February renewal adds $20 once and preserves January",

  async () => {

    const f = fixture();

    await f.activate(1);

    await f.activate(2);

    // Advance to February 10.

    await f.advance(

      "2026-02-10T14:00:00.000Z"

    );

    const args = {

      memberId:
        id(2),

      requestId:
        id(800),

      period:
        "2026-02"

    };

    const first = await f.run(

      "monthly_payment",

      args

    );

    const count =
      f.events.length;

    const t =
      first.snapshot.totals;

    // Two $45 signups plus one $20 renewal.

    assert.equal(

      t.modelCashCents,

      11000

    );

    // Activation fees remain unchanged.

    assert.equal(

      t.enrollmentCollectedCents,

      5000

    );

    // Three $20 membership payments.

    assert.equal(

      t.monthlyCollectedCents,

      6000

    );

    // Three $2 pool contributions.

    assert.equal(

      t.poolContributedCents,

      600

    );

    assert.equal(

      t.paymentCount,

      3

    );

    // Retry the same renewal.

    const retry = await f.run(

      "monthly_payment",

      args

    );

    assert.equal(

      retry.duplicate,

      true

    );

    assert.deepEqual(

      retry.snapshot,

      first.snapshot

    );

    // Same request ID with a different period.

    await f.reject(

      "TESTING_REQUEST_CONFLICT",

      "monthly_payment",

      {

        ...args,

        period:
          "2026-03"

      }

    );

    // Prevent duplicate membership periods.

    for (const period of [

      "2026-01",

      "2026-02"

    ]) {

      await f.reject(

        "PERIOD_ALREADY_PAID",

        "monthly_payment",

        {

          memberId:
            id(2),

          period

        }

      );

    }

    assert.equal(

      f.events.length,

      count

    );

  }

);

// ============================================================
// TEST 5
// EASTERN TIME DECEMBER TO JANUARY ROLLOVER
// ============================================================

test(

  "Eastern December signup renews January 10",

  async () => {

    const f = fixture();

    // January 1 UTC is still December 31 in Eastern time.

    f.scenario.created_at =
      "2027-01-01T02:00:00.000Z";

    const {

      result

    } = await f.activate(1);

    assert.deepEqual(

      result.periods,

      ["2026-12"]

    );

    assert.equal(

      result.nextBillingDate,

      "2027-01-10"

    );

    await f.advance(

      "2027-01-10T14:00:00.000Z"

    );

    await f.run(

      "monthly_payment",

      {

        memberId:
          id(1),

        period:
          "2027-01"

      }

    );

    // $45 signup plus $20 renewal.

    assert.equal(

      (await f.read())

        .snapshot

        .totals

        .modelCashCents,

      6500

    );

  }

);

// ============================================================
// TEST 6
// FAILED EVENT SAVE AND RETRY
// ============================================================

test(

  "failed event save leaves no partial activation or allocation",

  async () => {

    const f = fixture();

    const args = {

      memberId:
        id(1),

      requestId:
        id(801)

    };

    f.failNextInsert();

    assert.equal(

      (

        await f.command(

          "enrollment_payment",

          args

        )

      ).statusCode,

      503

    );

    const t =

      (await f.read()).snapshot.totals;

    // Ensure no partial transaction remains.

    for (const key of [

      "enrollmentCollectedCents",

      "monthlyCollectedCents",

      "poolContributedCents",

      "modelCashCents",

      "paymentCount"

    ]) {

      assert.equal(

        t[key],

        0

      );

    }

    // Retry the exact same payment.

    await f.run(

      "enrollment_payment",

      args

    );

    const after =

      (await f.read()).snapshot.totals;

    assert.equal(

      after.enrollmentCollectedCents,

      2500

    );

    assert.equal(

      after.modelCashCents,

      4500

    );

    assert.equal(

      f.events.length,

      1

    );

  }

);

// ============================================================
// TEST 7
// HISTORICAL $25 ENROLLMENT COMPATIBILITY
// ============================================================

test(

  "historical $25 activation stays pending alongside a new $45 signup",

  async () => {

    const f = fixture();

    await f.activate(1);

    const old =
      f.events[0];

    // Reconstruct the historical payment format.

    delete old.input.billingVersion;

    old.result = {

      kind:
        "enrollment",

      memberId:
        "sim_" + id(1),

      amountCents:
        2500,

      paymentId:

        "sim_" +

        old.input.command.requestId,

      periods: [],

      paidAt:
        f.scenario.created_at,

      simulated:
        true,

      duplicate:
        false

    };

    // Historical $25 payment still requires the first month.

    assert.equal(

      (

        await f.read(

          1,

          f.memberships

        )

      ).membership.membershipStatus,

      "pending"

    );

    // New regular signup processes $45.

    await f.activate(2);

    const {

      snapshot,

      profile

    } = await f.read(2);

    // $25 historical payment plus $45 signup.

    assert.equal(

      snapshot.totals.modelCashCents,

      7000

    );

    assert.equal(

      snapshot.totals.paymentCount,

      2

    );

    assert.equal(

      snapshot.totals.poolContributedCents,

      200

    );

    assert.equal(

      profile.payments.length,

      1

    );

    assert.equal(

      profile.payments[0].amountCents,

      4500

    );

  }

);

// ============================================================
// TEST 8
// $1,000 LIFETIME FOUNDER MEMBERSHIP
// ============================================================

test(

  "$1,000 Founder purchase replaces regular charges and permits recruiting",

  async () => {

    const f = fixture([

      founder(1),

      member(2, 1)

    ]);

    const {

      snapshot

    } = await f.buy(1);

    assert.equal(

      snapshot.totals.founderCollectedCents,

      100000

    );

    assert.equal(

      snapshot.totals.poolContributedCents,

      0

    );

    assert.equal(

      snapshot.awards.length,

      0

    );

    const {

      membership

    } = await f.read(

      1,

      f.memberships

    );

    assert.equal(

      membership.lifetimeFounder,

      true

    );

    assert.equal(

      membership.membershipStatus,

      "active"

    );

    assert.equal(

      membership.charges.monthlyChargeCents,

      0

    );

    // Founders cannot be charged regular signup fees.

    await f.reject(

      "INVALID_ENROLLMENT_PAYMENT",

      "enrollment_payment",

      {

        memberId:
          id(1)

      }

    );

    // Founders cannot receive regular monthly charges.

    await f.reject(

      "INVALID_MONTHLY_PAYMENT",

      "monthly_payment",

      {

        memberId:
          id(1),

        period:
          "2026-01"

      }

    );

    // Founders can earn direct referral rewards.

    await f.activate(2);

    assert.equal(

      (await f.read(1))

        .profile

        .earnings

        .directCents,

      700

    );

  }

);

// ============================================================
// TEST 9
// TWO MISSED MONTHS AND $40 REACTIVATION
// ============================================================

test(

  "two missed months suspend benefits and $40 recovery preserves referrals",

  async () => {

    const f = fixture();

    for (const n of [1, 2, 3]) {

      await f.activate(n);

    }

    await f.advance(

      "2026-03-10T14:00:00.000Z"

    );

    const months = [

      "2026-02",

      "2026-03"

    ];

    // Record two missed membership payments.

    for (const period of months) {

      await f.run(

        "failed_payment",

        {

          memberId:
            id(2),

          period

        }

      );

    }

    const suspended = (

      await f.read(

        2,

        f.memberships

      )

    ).membership;

    assert.equal(

      suspended.membershipStatus,

      "suspended"

    );

    assert.equal(

      suspended.benefitsActive,

      false

    );

    assert.equal(

      suspended.arrearsCents,

      4000

    );

    assert.deepEqual(

      suspended.missedPeriods,

      months

    );

    const before =

      (await f.read()).snapshot.totals;

    // Reactivate by collecting both missed months.

    const after = (

      await f.run(

        "reactivation",

        {

          memberId:
            id(2)

        }

      )

    ).snapshot.totals;

    assert.equal(

      after.monthlyCollectedCents -

      before.monthlyCollectedCents,

      4000

    );

    assert.equal(

      after.poolContributedCents -

      before.poolContributedCents,

      400

    );

    // Never charge the activation fee again.

    assert.equal(

      after.enrollmentCollectedCents,

      before.enrollmentCollectedCents

    );

    const recovered = await f.read(

      2,

      f.memberships

    );

    assert.equal(

      recovered.membership.membershipStatus,

      "active"

    );

    assert.equal(

      recovered.membership.arrearsCents,

      0

    );

    // Preserve sponsor.

    assert.equal(

      recovered.membership.referrerId,

      id(1)

    );

    // Preserve recruited team.

    assert.equal(

      recovered.profile.directReferrals[0].id,

      "sim_" + id(3)

    );

  }

);

// ============================================================
// TEST 10
// $100 TEAM-BUILDING BONUS
// ============================================================

test(

  "ten distinct recruits earn one $100 bonus and renewals do not repeat it",

  async () => {

    const f = fixture([

      founder(1),

      ...Array.from(

        {

          length: 10

        },

        (_, i) =>

          member(

            i + 2,

            1

          )

      )

    ]);

    await f.buy(1);

    // Activate nine qualifying recruits.

    for (

      let n = 2;

      n <= 10;

      n++

    ) {

      await f.activate(n);

    }

    const bonus = async () =>

      (await f.read(1))

        .profile

        .earnings

        .bonusCents;

    // Nine qualifying recruits earn no milestone.

    assert.equal(

      await bonus(),

      0

    );

    // Activate the tenth qualifying recruit.

    await f.activate(11);

    assert.equal(

      await bonus(),

      10000

    );

    // Advance to the following month.

    await f.advance(

      "2026-02-10T14:00:00.000Z"

    );

    await f.run(

      "monthly_payment",

      {

        memberId:
          id(2),

        period:
          "2026-02"

      }

    );

    // A renewal cannot generate another recruitment milestone.

    assert.equal(

      await bonus(),

      10000

    );

    // Award creation does not automatically execute a payout.

    assert.equal(

      (await f.read())

        .snapshot

        .totals

        .simulatedPaidCents,

      0

    );

  }

);

// ============================================================
// TEST 11
// FOUR QUALIFYING RECRUITS AND 30-DAY PAYOUT HOLD
// ============================================================

test(

  "four recruits and 30 days gate a single $7 commission payout",

  async () => {

    const f = fixture([

      founder(1),

      ...[2, 3, 4, 5].map(

        n => member(n, 1)

      )

    ]);

    await f.buy(1);

    await f.activate(2);

    const award =

      (await f.read(1))

        .profile

        .awards

        .find(

          a => a.kind === "direct"

        );

    assert.ok(

      award.eligibility.blockers.includes(

        "FOUR_QUALIFYING_RECRUITS_REQUIRED"

      )

    );

    const awardId =
      award.id;

    const blocked = () =>

      f.reject(

        "MODEL_PAYOUT_BLOCKED",

        "payout_simulation",

        {

          awardId

        },

        f.payouts

      );

    // One qualifying recruit is insufficient.

    await blocked();

    // Complete four qualifying recruits.

    for (const n of [3, 4, 5]) {

      await f.activate(n);

    }

    // One millisecond before the holding period ends.

    await f.advance(

      "2026-02-08T23:59:59.999Z",

      f.payouts

    );

    await blocked();

    // Exactly 30 days after award creation.

    await f.advance(

      "2026-02-09T00:00:00.000Z",

      f.payouts

    );

    const pay = () =>

      f.run(

        "payout_simulation",

        {

          awardId,

          requestId:
            id(802)

        },

        f.payouts

      );

    assert.equal(

      (await pay())

        .snapshot

        .totals

        .simulatedPaidCents,

      700

    );

    // Duplicate payout request.

    assert.equal(

      (await pay()).duplicate,

      true

    );

    // Another request cannot repay the same award.

    await blocked();

    assert.equal(

      (

        await f.read(

          1,

          f.payouts

        )

      ).payouts.totals.paidCents,

      700

    );

  }

);

// ============================================================
// TEST 12
// QUARTERLY FOUNDER POOL DISTRIBUTION
// ============================================================

test(

  "quarterly pool uses equal shares under the cross-state simulation assumption",

  async () => {

    const f = fixture([

      founder(1, "FL"),

      founder(2, "GA"),

      ...[3, 4, 5, 6].map(

        n => member(n, 1)

      ),

      ...[7, 8, 9, 10].map(

        n => member(

          n,

          2,

          "regular",

          "GA"

        )

      )

    ]);

    // Activate both Founders.

    for (const n of [1, 2]) {

      await f.buy(n);

    }

    // Activate eight regular members.

    for (

      let n = 3;

      n <= 10;

      n++

    ) {

      await f.activate(n);

    }

    const fields = {

      periodStart:
        "2026-01-01T00:00:00.000Z",

      periodEnd:
        "2026-04-01T00:00:00.000Z"

    };

    // The quarter must be completed first.

    await f.reject(

      "INVALID_POOL_PERIOD",

      "pool_close",

      fields,

      f.payouts

    );

    await f.advance(

      fields.periodEnd,

      f.payouts

    );

    const close = () =>

      f.run(

        "pool_close",

        {

          ...fields,

          requestId:
            id(803)

        },

        f.payouts

      );

    const {

      pool

    } = await close();

    // Eight regular members × $2 each = $16.

    assert.equal(

      pool.contributedCents,

      1600

    );

    assert.equal(

      pool.awardedCents,

      1600

    );

    assert.equal(

      pool.uncommittedCents,

      0

    );

    // Two qualifying Founders receive $8 each
    // under the testing policy.

    for (const n of [1, 2]) {

      assert.equal(

        (await f.read(n))

          .profile

          .earnings

          .founderPoolCents,

        800

      );

    }

    // Duplicate distribution protection.

    assert.equal(

      (await close()).duplicate,

      true

    );

    await f.reject(

      "POOL_PERIOD_ALREADY_ALLOCATED",

      "pool_close",

      fields,

      f.payouts

    );

  }

);

// ============================================================
// TEST 13
// INVALID PAYMENT AND SCENARIO PROTECTION
// ============================================================

test(

  "reject client pricing, unknown members, other owners and archived scenarios",

  async () => {

    const f = fixture();

    const send = async fields =>

      (

        await f.command(

          "enrollment_payment",

          fields

        )

      ).statusCode;

    // Reject client-controlled pricing.

    assert.equal(

      await send({

        memberId:
          id(1),

        amountCents:
          1

      }),

      400

    );

    // Reject a manually supplied enrollment period.

    assert.equal(

      await send({

        memberId:
          id(1),

        period:
          "2026-01"

      }),

      400

    );

    // Reject a member outside the testing roster.

    assert.equal(

      await send({

        memberId:
          id(99)

      }),

      404

    );

    // Reject another administrator's scenario.

    f.scenario.created_by_auth_user_id =
      id(902);

    assert.equal(

      await send({

        memberId:
          id(1)

      }),

      404

    );

    // Restore ownership.

    f.scenario.created_by_auth_user_id =
      owner;

    // Archive the scenario.

    f.scenario.status =
      "archived";

    assert.equal(

      await send({

        memberId:
          id(1)

      }),

      409

    );

    // No invalid requests should create payment events.

    assert.equal(

      f.events.length,

      0

    );

  }

);