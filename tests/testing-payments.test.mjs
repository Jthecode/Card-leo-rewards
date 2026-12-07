// File 143 — tests/testing-payments.test.mjs
// Card Leo Rewards — Financial Payment Verification
//
// Run:
// node --test tests/testing-payments.test.mjs
//
// Uses real staging handlers with an in-memory database fixture.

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

/* ==========================================================================
   TEST CONFIGURATION
============================================================================ */

const id = n =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const scenarioId = id(900);
const owner = id(901);

const origin =
  "https://stage.example.invalid";

const project =
  "aaaaaaaaaaaaaaaaaaaa";

const env = {
  CARDLEO_TESTING_ENABLED:
    "true",

  CARDLEO_TEST_SUPABASE_PROJECT_REF:
    project,

  CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF:
    "bbbbbbbbbbbbbbbbbbbb",

  SUPABASE_URL:
    `https://${project}.supabase.co`,

  SUPABASE_SERVICE_ROLE_KEY:
    "fixture",

  CARDLEO_TEST_SITE_URL:
    origin,

  CARDLEO_SITE_URL:
    origin
};

/* ==========================================================================
   TEST MEMBER FACTORY
============================================================================ */

function member(
  n,
  sponsor = null,
  kind = "regular",
  state = "FL"
) {
  return {
    n,
    sponsor,
    kind,
    state
  };
}

/* ==========================================================================
   ISOLATED PAYMENT DATABASE
============================================================================ */

function fixture(
  roster = [
    member(1),
    member(2, 1),
    member(3, 2)
  ]
) {
  const tables = {
    clr_testing_scenarios: [
      {
        id:
          scenarioId,

        status:
          "active",

        created_by_auth_user_id:
          owner,

        created_at:
          "2026-01-10T00:00:00.000Z"
      }
    ],

    clr_testing_members:
      roster.map(row => ({
        scenario_id:
          scenarioId,

        signup_id:
          id(row.n),

        member: {
          id:
            id(row.n),

          email:
            `member-${id(row.n)}@cardleo-test.invalid`,

          source:
            "testing-center",

          state:
            row.state,

          signup_page:
            row.kind === "founder"
              ? "founders.html"
              : "signup.html"
        }
      })),

    clr_referral_links:
      roster
        .filter(
          row => row.sponsor !== null
        )
        .map(row => ({
          recruited_signup_id:
            id(row.n),

          referrer_signup_id:
            id(row.sponsor)
        })),

    clr_testing_events:
      []
  };

  let nextRequest = 1000;

  let failInsert = false;

  /* ========================================================================
     DATABASE QUERY FIXTURE
  ======================================================================== */

  class Query {
    constructor(table) {
      assert.ok(
        Object.hasOwn(tables, table),
        `Unexpected table: ${table}`
      );

      this.table = table;
      this.filters = [];
    }

    select() {
      return this;
    }

    eq(key, value) {
      this.filters.push(
        row => row[key] === value
      );

      return this;
    }

    in(key, values) {
      this.filters.push(
        row => values.includes(row[key])
      );

      return this;
    }

    limit(n) {
      this.maximum = n;
      return this;
    }

    maybeSingle() {
      this.one = true;
      return this;
    }

    single() {
      this.one = true;
      return this;
    }

    insert(value) {
      this.pending = value;
      return this;
    }

    execute() {
      const rows =
        tables[this.table];

      /* --------------------------------------------------------------------
         SAVE SIMULATED PAYMENT EVENT
      -------------------------------------------------------------------- */

      if (this.pending) {
        assert.equal(
          this.table,
          "clr_testing_events"
        );

        if (failInsert) {
          failInsert = false;

          return {
            error: {
              code: "FIXTURE_FAILURE"
            }
          };
        }

        /* ------------------------------------------------------------------
           DUPLICATE EVENT PREVENTION
        ------------------------------------------------------------------ */

        if (
          rows.some(
            row =>
              row.scenario_id ===
                this.pending.scenario_id &&

              row.request_key ===
                this.pending.request_key
          )
        ) {
          return {
            error: {
              code: "23505"
            }
          };
        }

        const data = {
          ...this.pending,

          id:
            id(5000 + rows.length)
        };

        rows.push(
          structuredClone(data)
        );

        return {
          data
        };
      }

      /* --------------------------------------------------------------------
         READ SIMULATED PAYMENT RECORDS
      -------------------------------------------------------------------- */

      const matches =
        rows
          .filter(
            row =>
              this.filters.every(
                filter => filter(row)
              )
          )
          .slice(
            0,
            this.maximum
          );

      return {
        data:
          structuredClone(
            this.one
              ? matches[0] ?? null
              : matches
          )
      };
    }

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

  /* ========================================================================
     PAYMENT API DEPENDENCIES
  ======================================================================== */

  const client = {
    from:
      table => new Query(table)
  };

  const options = {
    env,

    authenticate:
      async () => ({
        admin: {
          userId: owner
        },

        client
      }),

    rateLimit:
      () => ({
        allowed: true
      })
  };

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

  /* ========================================================================
     SIMULATED API REQUEST
  ======================================================================== */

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

  /* ========================================================================
     EXECUTE PAYMENT COMMAND
  ======================================================================== */

  async function command(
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
          id(nextRequest++),

        ...fields
      }
    );
  }

  /* ========================================================================
     VERIFY SUCCESSFUL PAYMENT COMMAND
  ======================================================================== */

  async function succeed(
    action,
    fields = {},
    handler = payments
  ) {
    const res =
      await command(
        action,
        fields,
        handler
      );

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

  /* ========================================================================
     READ MEMBER OR SCENARIO FINANCIAL PROFILE
  ======================================================================== */

  async function read(
    n,
    handler = payments
  ) {
    const res =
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
                  memberId: id(n)
                }
          )
        }
      );

    assert.equal(
      res.statusCode,
      200,
      JSON.stringify(res.body)
    );

    return res.body;
  }

  /* ========================================================================
     ACTIVATE REGULAR MEMBER

     $25 enrollment
     $20 first monthly membership
  ======================================================================== */

  async function activate(n) {
    await succeed(
      "enrollment_payment",

      {
        memberId: id(n)
      }
    );

    return succeed(
      "monthly_payment",

      {
        memberId:
          id(n),

        period:
          "2026-01"
      }
    );
  }

  return {
    tables,
    command,
    succeed,
    read,
    activate,
    memberships,
    payouts,

    failNextInsert() {
      failInsert = true;
    }
  };
}

/* ==========================================================================
   TEST 1 — $25 ONE-TIME ENROLLMENT PAYMENT
============================================================================ */

test(
  "$25 enrollment alone creates no commission or pool contribution",

  async () => {
    const f = fixture();

    const { snapshot } =
      await f.succeed(
        "enrollment_payment",

        {
          memberId: id(1)
        }
      );

    assert.equal(
      snapshot.totals.enrollmentCollectedCents,
      2500
    );

    assert.equal(
      snapshot.totals.monthlyCollectedCents,
      0
    );

    assert.equal(
      snapshot.totals.poolContributedCents,
      0
    );

    assert.equal(
      snapshot.awards.length,
      0
    );

    assert.equal(
      (
        await f.read(1, f.memberships)
      ).membership.membershipStatus,

      "pending"
    );
  }
);

/* ==========================================================================
   TEST 2 — $20 MONTHLY MEMBERSHIP ALLOCATION

   Card Leo allocation:      $10
   Direct referral:           $7
   Second-level referral:     $1
   Founder pool:              $2

   Total:                    $20
============================================================================ */

test(
  "$20 monthly allocation reconciles company, direct, override and pool cents",

  async () => {
    const f = fixture();

    await f.activate(1);
    await f.activate(2);

    const before =
      (await f.read()).snapshot;

    const after =
      (await f.activate(3)).snapshot;

    const delta =
      key =>
        after.totals[key] -
        before.totals[key];

    /* ----------------------------------------------------------------------
       VERIFY MEMBERSHIP PAYMENT
    ---------------------------------------------------------------------- */

    assert.equal(
      delta("monthlyCollectedCents"),
      2000
    );

    /* ----------------------------------------------------------------------
       VERIFY $10 CARD LEO ALLOCATION
    ---------------------------------------------------------------------- */

    assert.equal(
      delta("companyAllocatedCents"),
      1000
    );

    /* ----------------------------------------------------------------------
       VERIFY $2 FOUNDER POOL CONTRIBUTION
    ---------------------------------------------------------------------- */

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

    /* ----------------------------------------------------------------------
       VERIFY $7 DIRECT COMMISSION
    ---------------------------------------------------------------------- */

    assert.equal(
      awards.find(
        a => a.kind === "direct"
      ).amountCents,

      700
    );

    assert.equal(
      awards.find(
        a => a.kind === "direct"
      ).memberId,

      "sim_" + id(2)
    );

    /* ----------------------------------------------------------------------
       VERIFY $1 SECOND-LEVEL COMMISSION
    ---------------------------------------------------------------------- */

    assert.equal(
      awards.find(
        a => a.kind === "second_level"
      ).amountCents,

      100
    );

    assert.equal(
      awards.find(
        a => a.kind === "second_level"
      ).memberId,

      "sim_" + id(1)
    );

    /* ----------------------------------------------------------------------
       VERIFY COMPLETE FINANCIAL RECONCILIATION
    ---------------------------------------------------------------------- */

    assert.equal(
      1000 +
      200 +
      awards.reduce(
        (sum, a) =>
          sum + a.amountCents,

        0
      ),

      2000
    );

    /* ----------------------------------------------------------------------
       VERIFY MEMBER COMMISSIONS
    ---------------------------------------------------------------------- */

    assert.equal(
      (await f.read(1))
        .profile.earnings.lifetimeCents,

      800
    );

    assert.equal(
      (await f.read(2))
        .profile.earnings.lifetimeCents,

      700
    );

    /* ----------------------------------------------------------------------
       VERIFY MEMBERSHIP ACTIVATION
    ---------------------------------------------------------------------- */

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

/* ==========================================================================
   TEST 3 — DUPLICATE PAYMENT PREVENTION
============================================================================ */

test(
  "payment request retries never duplicate charges and conflicting requests fail",

  async () => {
    const f = fixture();

    await f.activate(1);

    await f.succeed(
      "enrollment_payment",

      {
        memberId: id(2)
      }
    );

    const fields = {
      requestId:
        id(800),

      memberId:
        id(2),

      period:
        "2026-01"
    };

    const first =
      await f.succeed(
        "monthly_payment",
        fields
      );

    const count =
      f.tables.clr_testing_events.length;

    const retry =
      await f.succeed(
        "monthly_payment",
        fields
      );

    assert.equal(
      retry.duplicate,
      true
    );

    assert.deepEqual(
      retry.snapshot,
      first.snapshot
    );

    /* ----------------------------------------------------------------------
       REQUEST IDENTIFIER CONFLICT
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "monthly_payment",

          {
            ...fields,

            period: "2026-02"
          }
        )
      ).body.code,

      "TESTING_REQUEST_CONFLICT"
    );

    /* ----------------------------------------------------------------------
       ALREADY PAID MONTH
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "monthly_payment",

          {
            memberId:
              id(2),

            period:
              "2026-01"
          }
        )
      ).body.code,

      "PERIOD_ALREADY_PAID"
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      count
    );
  }
);

/* ==========================================================================
   TEST 4 — PAYMENT SAVE FAILURE AND RECOVERY
============================================================================ */

test(
  "failed event save can be retried without recording duplicate payments",

  async () => {
    const f = fixture();

    const fields = {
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
          fields
        )
      ).statusCode,

      503
    );

    assert.equal(
      (await f.read())
        .snapshot.totals.enrollmentCollectedCents,

      0
    );

    await f.succeed(
      "enrollment_payment",
      fields
    );

    assert.equal(
      (await f.read())
        .snapshot.totals.enrollmentCollectedCents,

      2500
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      1
    );
  }
);

/* ==========================================================================
   TEST 5 — $1,000 FOUNDER LIFETIME MEMBERSHIP
============================================================================ */

test(
  "$1000 founder purchase grants lifetime membership and excludes monthly charges",

  async () => {
    const f = fixture([
      member(
        1,
        null,
        "founder"
      ),

      member(2, 1)
    ]);

    const { snapshot } =
      await f.succeed(
        "founder_payment",

        {
          memberId: id(1)
        }
      );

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

    const { membership } =
      await f.read(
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

    /* ----------------------------------------------------------------------
       PREVENT FOUNDER MONTHLY CHARGES
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "monthly_payment",

          {
            memberId:
              id(1),

            period:
              "2026-01"
          }
        )
      ).body.code,

      "INVALID_MONTHLY_PAYMENT"
    );

    /* ----------------------------------------------------------------------
       FOUNDERS CAN STILL EARN COMMISSIONS
    ---------------------------------------------------------------------- */

    await f.activate(2);

    assert.equal(
      (await f.read(1))
        .profile.earnings.directCents,

      700
    );
  }
);

/* ==========================================================================
   TEST 6 — FAILED PAYMENT AND $40 MEMBERSHIP REACTIVATION
============================================================================ */

test(
  "two missed months suspend benefits; $40 reactivation preserves referrals",

  async () => {
    const f = fixture();

    await f.activate(1);
    await f.activate(2);
    await f.activate(3);

    /* ----------------------------------------------------------------------
       ADVANCE TEST CLOCK
    ---------------------------------------------------------------------- */

    await f.succeed(
      "advance_clock",

      {
        at:
          "2026-03-10T00:00:00.000Z"
      }
    );

    /* ----------------------------------------------------------------------
       SIMULATE TWO MISSED MONTHLY PAYMENTS
    ---------------------------------------------------------------------- */

    for (const period of [
      "2026-02",
      "2026-03"
    ]) {
      await f.succeed(
        "failed_payment",

        {
          memberId:
            id(2),

          period
        }
      );
    }

    const suspended =
      (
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

      [
        "2026-02",
        "2026-03"
      ]
    );

    /* ----------------------------------------------------------------------
       SIMULATE $40 REACTIVATION
    ---------------------------------------------------------------------- */

    const before =
      (await f.read()).snapshot;

    const after =
      (
        await f.succeed(
          "reactivation",

          {
            memberId: id(2)
          }
        )
      ).snapshot;

    assert.equal(
      after.totals.monthlyCollectedCents -
      before.totals.monthlyCollectedCents,

      4000
    );

    /* ----------------------------------------------------------------------
       VERIFY TWO RECOVERED POOL CONTRIBUTIONS
    ---------------------------------------------------------------------- */

    assert.equal(
      after.totals.poolContributedCents -
      before.totals.poolContributedCents,

      400
    );

    const recovered =
      await f.read(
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

    /* ----------------------------------------------------------------------
       VERIFY REFERRAL NETWORK REMAINS ATTACHED
    ---------------------------------------------------------------------- */

    assert.equal(
      recovered.membership.referrerId,
      id(1)
    );

    assert.equal(
      recovered.profile.directReferrals[0].id,

      "sim_" + id(3)
    );
  }
);

/* ==========================================================================
   TEST 7 — PAYOUT ELIGIBILITY AND 30-DAY HOLD
============================================================================ */

test(
  "payouts require four qualified recruits and 30 days; duplicate payouts are prevented",

  async () => {
    const f = fixture([
      member(
        1,
        null,
        "founder"
      ),

      ...[2, 3, 4, 5].map(
        n => member(n, 1)
      )
    ]);

    await f.succeed(
      "founder_payment",

      {
        memberId: id(1)
      }
    );

    await f.activate(2);

    const awardId =
      (await f.read(1))
        .profile.awards[0].id;

    /* ----------------------------------------------------------------------
       BLOCK PAYOUT WITH INSUFFICIENT REFERRALS
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "payout_simulation",

          {
            awardId
          },

          f.payouts
        )
      ).body.code,

      "MODEL_PAYOUT_BLOCKED"
    );

    for (const n of [
      3,
      4,
      5
    ]) {
      await f.activate(n);
    }

    /* ----------------------------------------------------------------------
       VERIFY PAYOUT IS BLOCKED BEFORE HOLD EXPIRES
    ---------------------------------------------------------------------- */

    await f.succeed(
      "advance_clock",

      {
        at:
          "2026-02-08T23:59:59.999Z"
      },

      f.payouts
    );

    assert.equal(
      (
        await f.command(
          "payout_simulation",

          {
            awardId
          },

          f.payouts
        )
      ).body.code,

      "MODEL_PAYOUT_BLOCKED"
    );

    /* ----------------------------------------------------------------------
       COMPLETE 30-DAY HOLD
    ---------------------------------------------------------------------- */

    await f.succeed(
      "advance_clock",

      {
        at:
          "2026-02-09T00:00:00.000Z"
      },

      f.payouts
    );

    const fields = {
      awardId,

      requestId:
        id(802)
    };

    /* ----------------------------------------------------------------------
       SIMULATE APPROVED $7 PAYOUT
    ---------------------------------------------------------------------- */

    const paid =
      await f.succeed(
        "payout_simulation",
        fields,
        f.payouts
      );

    assert.equal(
      paid.snapshot.totals.simulatedPaidCents,
      700
    );

    /* ----------------------------------------------------------------------
       VERIFY IDEMPOTENT PAYOUT RETRY
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.succeed(
          "payout_simulation",
          fields,
          f.payouts
        )
      ).duplicate,

      true
    );

    /* ----------------------------------------------------------------------
       PREVENT PAYING SAME AWARD TWICE
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "payout_simulation",

          {
            awardId
          },

          f.payouts
        )
      ).body.code,

      "MODEL_PAYOUT_BLOCKED"
    );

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

/* ==========================================================================
   TEST 8 — QUARTERLY NATIONAL FOUNDER POOL
============================================================================ */

test(
  "one quarterly founder pool distributes equally across eligible states",

  async () => {
    const f = fixture([
      member(
        1,
        null,
        "founder",
        "FL"
      ),

      member(
        2,
        null,
        "founder",
        "GA"
      ),

      ...[3, 4, 5, 6].map(
        n => member(n, 1)
      ),

      ...[7, 8, 9, 10].map(
        n =>
          member(
            n,
            2,
            "regular",
            "GA"
          )
      )
    ]);

    /* ----------------------------------------------------------------------
       ACTIVATE FLORIDA AND GEORGIA FOUNDERS
    ---------------------------------------------------------------------- */

    for (const n of [1, 2]) {
      await f.succeed(
        "founder_payment",

        {
          memberId: id(n)
        }
      );
    }

    /* ----------------------------------------------------------------------
       ACTIVATE EIGHT REGULAR MEMBERS
    ---------------------------------------------------------------------- */

    for (let n = 3; n <= 10; n++) {
      await f.activate(n);
    }

    const fields = {
      periodStart:
        "2026-01-01T00:00:00.000Z",

      periodEnd:
        "2026-04-01T00:00:00.000Z"
    };

    /* ----------------------------------------------------------------------
       REJECT EARLY POOL DISTRIBUTION
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "pool_close",
          fields,
          f.payouts
        )
      ).body.code,

      "INVALID_POOL_PERIOD"
    );

    /* ----------------------------------------------------------------------
       ADVANCE CLOCK TO END OF QUARTER
    ---------------------------------------------------------------------- */

    await f.succeed(
      "advance_clock",

      {
        at: fields.periodEnd
      },

      f.payouts
    );

    const closed =
      await f.succeed(
        "pool_close",

        {
          ...fields,

          requestId: id(803)
        },

        f.payouts
      );

    /* ----------------------------------------------------------------------
       VERIFY TOTAL FOUNDER POOL

       8 membership payments × $2 = $16
       2 eligible founders = $8 each
    ---------------------------------------------------------------------- */

    assert.equal(
      closed.pool.contributedCents,
      1600
    );

    assert.equal(
      closed.pool.awardedCents,
      1600
    );

    assert.equal(
      closed.pool.uncommittedCents,
      0
    );

    for (const n of [1, 2]) {
      assert.equal(
        (await f.read(n))
          .profile.earnings.founderPoolCents,

        800
      );
    }

    /* ----------------------------------------------------------------------
       VERIFY DISTRIBUTION RETRY
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.succeed(
          "pool_close",

          {
            ...fields,

            requestId: id(803)
          },

          f.payouts
        )
      ).duplicate,

      true
    );

    /* ----------------------------------------------------------------------
       PREVENT DUPLICATE QUARTERLY DISTRIBUTION
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "pool_close",
          fields,
          f.payouts
        )
      ).body.code,

      "POOL_PERIOD_ALREADY_ALLOCATED"
    );
  }
);

/* ==========================================================================
   TEST 9 — PAYMENT INPUT AND SCENARIO VALIDATION
============================================================================ */

test(
  "invalid amounts, outside roster accounts and archived scenarios cannot record payments",

  async () => {
    const f = fixture();

    /* ----------------------------------------------------------------------
       REJECT CUSTOM PAYMENT AMOUNTS
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "enrollment_payment",

          {
            memberId:
              id(1),

            amountCents:
              1
          }
        )
      ).statusCode,

      400
    );

    /* ----------------------------------------------------------------------
       REJECT UNREGISTERED TEST MEMBER
    ---------------------------------------------------------------------- */

    assert.equal(
      (
        await f.command(
          "enrollment_payment",

          {
            memberId: id(99)
          }
        )
      ).statusCode,

      404
    );

    /* ----------------------------------------------------------------------
       REJECT ARCHIVED SCENARIO
    ---------------------------------------------------------------------- */

    f.tables
      .clr_testing_scenarios[0]
      .status = "archived";

    assert.equal(
      (
        await f.command(
          "enrollment_payment",

          {
            memberId: id(1)
          }
        )
      ).statusCode,

      409
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      0
    );
  }
);