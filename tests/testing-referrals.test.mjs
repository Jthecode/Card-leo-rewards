// File 142 — tests/testing-referrals.test.mjs
// Card Leo Rewards — Referral System Verification
//
// Run:
// node --test tests/testing-referrals.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  createTestingReferralsHandler
} from "../api/admin/testing-referrals.js";

import {
  createTestingPaymentsHandler
} from "../api/admin/testing-payments.js";

import {
  createAuthMeHandler
} from "../api/auth/me.js";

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
   TESTING DATABASE FIXTURE
============================================================================ */

function fixture(count = 4) {
  const members =
    Array.from(
      { length: count },

      (_, index) => {
        const memberId =
          id(index + 1);

        return {
          id:
            memberId,

          email:
            `member-${memberId}@cardleo-test.invalid`,

          first_name:
            "Member",

          last_name:
            String(index + 1),

          state:
            "FL",

          source:
            "testing-center",

          signup_page:
            "signup.html",

          status:
            "pending",

          session_token:
            createHash("sha256")
              .update(memberId)
              .digest("hex"),

          session_expires_at:
            "2026-03-01T00:00:00Z"
        };
      }
    );

  /* ------------------------------------------------------------------------
     ISOLATED TABLES
  ------------------------------------------------------------------------ */

  const tables = {
    signups:
      members,

    clr_testing_members:
      members.map(
        (member, index) => ({
          scenario_id:
            scenarioId,

          signup_id:
            member.id,

          slot_number:
            index + 1,

          member
        })
      ),

    clr_testing_scenarios: [
      {
        id:
          scenarioId,

        status:
          "active",

        created_by_auth_user_id:
          owner,

        created_at:
          "2026-01-10T00:00:00Z"
      }
    ],

    clr_referral_links:
      [],

    clr_testing_events:
      [],

    clr_founder_memberships:
      []
  };

  let requestNumber = 1000;
  let rpcCalls = 0;

  /* ------------------------------------------------------------------------
     DATABASE QUERY FIXTURE
  ------------------------------------------------------------------------ */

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

    order() {
      return this;
    }

    limit(n) {
      this.maximum = n;
      return this;
    }

    abortSignal() {
      return this;
    }

    insert(value) {
      this.pending = value;
      return this;
    }

    update(value) {
      this.patch = value;
      return this;
    }

    single() {
      this.one = true;
      return this;
    }

    maybeSingle() {
      this.one = true;
      return this;
    }

    execute() {
      const rows =
        tables[this.table];

      /* --------------------------------------------------------------------
         INSERT SIMULATED EVENT
      -------------------------------------------------------------------- */

      if (this.pending) {
        assert.equal(
          this.table,
          "clr_testing_events"
        );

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
         SELECT MATCHING RECORDS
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

      /* --------------------------------------------------------------------
         UPDATE SIMULATED EVENT
      -------------------------------------------------------------------- */

      if (this.patch) {
        assert.equal(
          this.table,
          "clr_testing_events"
        );

        matches.forEach(
          row =>
            Object.assign(
              row,
              this.patch
            )
        );
      }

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

  /* ==========================================================================
     DATABASE CLIENT FIXTURE
  ========================================================================== */

  const client = {
    from:
      table => new Query(table),

    /*
     * Simulates the SQL procedure's contract.
     * Live PostgreSQL verification is still required.
     */

    async rpc(
      name,

      {
        p_recruit: recruit,
        p_sponsor: sponsor
      }
    ) {
      assert.equal(
        name,
        "clr_link_referral"
      );

      rpcCalls++;

      const links =
        tables.clr_referral_links;

      const existing =
        links.find(
          row =>
            row.recruited_signup_id ===
            recruit
        );

      const error =
        message => ({
          error: {
            message
          }
        });

      /* --------------------------------------------------------------------
         EXISTING REFERRAL
      -------------------------------------------------------------------- */

      if (existing) {
        return existing.referrer_signup_id === sponsor

          ? {
              data: {
                linked: true,
                duplicate: true
              }
            }

          : error(
              "CLR_SPONSOR_IS_PERMANENT"
            );
      }

      /* --------------------------------------------------------------------
         REFERRAL CYCLE VALIDATION
      -------------------------------------------------------------------- */

      let ancestor = sponsor;

      while (ancestor) {
        if (ancestor === recruit) {
          return error(
            "CLR_REFERRAL_CYCLE"
          );
        }

        ancestor =
          links.find(
            row =>
              row.recruited_signup_id ===
              ancestor
          )?.referrer_signup_id;
      }

      /* --------------------------------------------------------------------
         SAVE REFERRAL RELATIONSHIP
      -------------------------------------------------------------------- */

      links.push({
        recruited_signup_id:
          recruit,

        referrer_signup_id:
          sponsor
      });

      return {
        data: {
          linked: true,
          duplicate: false
        }
      };
    }
  };

  /* ==========================================================================
     API HANDLERS
  ========================================================================== */

  const dependencies = {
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

  const referralHandler =
    createTestingReferralsHandler(
      dependencies
    );

  const paymentHandler =
    createTestingPaymentsHandler(
      dependencies
    );

  const profileHandler =
    createAuthMeHandler({
      env,

      verifyTesting:
        async () => ({
          client,

          configuration: {
            siteOrigin: origin
          }
        }),

      now:
        () =>
          Date.parse(
            "2026-01-20T00:00:00Z"
          )
    });

  /* ==========================================================================
     API REQUEST FIXTURE
  ========================================================================== */

  async function request(
    handler,
    method,
    body,
    query = {},
    headers = {}
  ) {
    const res = {
      headers: {},

      setHeader(key, value) {
        this.headers[key] = value;
      },

      getHeader(key) {
        return this.headers[key];
      },

      status(code) {
        this.statusCode = code;
        return this;
      },

      json(value) {
        this.body = value;
        return this;
      },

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
            "application/json",

          ...headers
        }
      },

      res
    );

    return res;
  }

  /* ==========================================================================
     LINK TEST MEMBER TO SPONSOR
  ========================================================================== */

  async function link(
    recruit,
    sponsor,
    requestId = id(requestNumber++)
  ) {
    return request(
      referralHandler,

      "POST",

      {
        action:
          "link_referral",

        scenarioId,

        memberId:
          id(recruit),

        referrerId:
          id(sponsor),

        requestId
      }
    );
  }

  /* ==========================================================================
     SIMULATE MEMBER ACTIVATION
  ========================================================================== */

  async function activate(n) {
    for (const action of [
      "enrollment_payment",
      "monthly_payment"
    ]) {
      const res =
        await request(
          paymentHandler,

          "POST",

          {
            scenarioId,

            action,

            requestId:
              id(requestNumber++),

            memberId:
              id(n),

            ...(
              action === "monthly_payment"

                ? {
                    period: "2026-01"
                  }

                : {}
            )
          }
        );

      assert.equal(
        res.statusCode,
        200,
        JSON.stringify(res.body)
      );
    }
  }

  /* ==========================================================================
     RETRIEVE INDIVIDUAL MEMBER PROFILE
  ========================================================================== */

  async function profile(n) {
    const member =
      members[n - 1];

    const token =
      member.session_token;

    const session =
      Buffer.from(
        JSON.stringify({
          signup_id: member.id,
          token
        })
      ).toString("base64url");

    const res =
      await request(
        profileHandler,

        "GET",

        null,

        {},

        {
          cookie:
            `cardleo_session=${session}; cardleo_session_token=${token}`
        }
      );

    assert.equal(
      res.statusCode,
      200,
      JSON.stringify(res.body)
    );

    assert.equal(
      res.body.data.simulated,
      true
    );

    return res.body.data.simulation;
  }

  return {
    tables,

    link,

    activate,

    profile,

    rpcCalls:
      () => rpcCalls,

    list:
      () =>
        request(
          referralHandler,
          "GET",
          null,
          { scenarioId }
        )
  };
}

/* ==========================================================================
   MEMBER ID HELPER
============================================================================ */

const ids =
  list =>
    list
      .map(member => member.id)
      .sort();

/* ==========================================================================
   TEST 1 — MULTILEVEL REFERRAL CHAIN

   A refers B
   B refers C
   C refers D

   A earns $8
   B earns $8
   C earns $7
   D earns $0
============================================================================ */

test(
  "A refers B, B refers C, C refers D: each member sees their own two-level commissions",

  async () => {
    const f = fixture();

    for (const [recruit, sponsor] of [
      [2, 1],
      [3, 2],
      [4, 3]
    ]) {
      assert.equal(
        (await f.link(recruit, sponsor))
          .statusCode,

        200
      );
    }

    /* ----------------------------------------------------------------------
       ACTIVATE ALL FOUR MEMBERS
    ---------------------------------------------------------------------- */

    for (let n = 1; n <= 4; n++) {
      await f.activate(n);
    }

    const [a, b, c, d] =
      await Promise.all(
        [1, 2, 3, 4].map(f.profile)
      );

    /* ----------------------------------------------------------------------
       VERIFY SPONSOR ASSIGNMENTS
    ---------------------------------------------------------------------- */

    assert.equal(
      a.sponsor,
      null
    );

    assert.equal(
      b.sponsor.id,
      id(1)
    );

    assert.equal(
      c.sponsor.id,
      id(2)
    );

    assert.equal(
      d.sponsor.id,
      id(3)
    );

    /* ----------------------------------------------------------------------
       VERIFY DIRECT AND SECOND-LEVEL NETWORKS
    ---------------------------------------------------------------------- */

    assert.deepEqual(
      ids(a.directReferrals),
      [id(2)]
    );

    assert.deepEqual(
      ids(a.teamReferrals),
      [id(3)]
    );

    assert.deepEqual(
      ids(b.directReferrals),
      [id(3)]
    );

    assert.deepEqual(
      ids(b.teamReferrals),
      [id(4)]
    );

    /* ----------------------------------------------------------------------
       VERIFY INDIVIDUAL COMMISSIONS
    ---------------------------------------------------------------------- */

    assert.deepEqual(
      [a, b, c, d].map(
        p => p.earnings.lifetimeCents
      ),

      [
        800,
        800,
        700,
        0
      ]
    );

    assert.equal(
      a.earnings.directCents,
      700
    );

    assert.equal(
      a.earnings.secondLevelCents,
      100
    );

    assert.equal(
      a.providerVerified,
      false
    );

    assert.equal(
      a.productionVerified,
      false
    );
  }
);

/* ==========================================================================
   TEST 2 — FIVE DIRECT REFERRALS AND FIVE SECOND-LEVEL REFERRALS

   Member A:
   5 direct referrals × $7 = $35
   5 second-level referrals × $1 = $5
   Total = $40
============================================================================ */

test(
  "A refers five members, each refers one: all eleven profiles reconcile",

  async () => {
    const f = fixture(11);

    /* ----------------------------------------------------------------------
       CREATE TEN REFERRAL RELATIONSHIPS
    ---------------------------------------------------------------------- */

    for (let n = 2; n <= 6; n++) {
      assert.equal(
        (await f.link(n, 1)).statusCode,
        200
      );

      assert.equal(
        (await f.link(n + 5, n))
          .statusCode,

        200
      );
    }

    /* ----------------------------------------------------------------------
       SIMULATE ALL MEMBER PAYMENTS
    ---------------------------------------------------------------------- */

    for (let n = 1; n <= 11; n++) {
      await f.activate(n);
    }

    const a =
      await f.profile(1);

    /* ----------------------------------------------------------------------
       VERIFY MEMBER A
    ---------------------------------------------------------------------- */

    assert.deepEqual(
      ids(a.directReferrals),

      [2, 3, 4, 5, 6].map(id)
    );

    assert.deepEqual(
      ids(a.teamReferrals),

      [7, 8, 9, 10, 11].map(id)
    );

    assert.equal(
      a.earnings.directCents,
      3500
    );

    assert.equal(
      a.earnings.secondLevelCents,
      500
    );

    assert.equal(
      a.earnings.lifetimeCents,
      4000
    );

    /* ----------------------------------------------------------------------
       VERIFY EACH DIRECT AND SECOND-LEVEL MEMBER
    ---------------------------------------------------------------------- */

    for (let n = 2; n <= 6; n++) {
      const b =
        await f.profile(n);

      const c =
        await f.profile(n + 5);

      assert.equal(
        b.sponsor.id,
        id(1)
      );

      assert.deepEqual(
        ids(b.directReferrals),

        [id(n + 5)]
      );

      assert.equal(
        b.earnings.lifetimeCents,
        700
      );

      assert.equal(
        c.sponsor.id,
        id(n)
      );

      assert.equal(
        c.earnings.lifetimeCents,
        0
      );
    }

    assert.equal(
      (await f.list())
        .body.links.length,

      10
    );
  }
);

/* ==========================================================================
   TEST 3 — UNPAID REFERRAL
============================================================================ */

test(
  "unpaid recruits appear in the network with zero earned commissions",

  async () => {
    const f = fixture();

    await f.link(2, 1);

    await f.activate(1);

    const a =
      await f.profile(1);

    assert.deepEqual(
      ids(a.directReferrals),

      [id(2)]
    );

    assert.equal(
      a.earnings.lifetimeCents,
      0
    );
  }
);

/* ==========================================================================
   TEST 4 — $100 PERSONAL RECRUITMENT BONUS

   10 qualifying direct referrals:
   $70 direct commissions
   $100 recruitment bonus
   $170 total earned
============================================================================ */

test(
  "ten qualified personal recruits trigger exactly one $100 bonus",

  async () => {
    const f = fixture(11);

    for (let n = 2; n <= 11; n++) {
      assert.equal(
        (await f.link(n, 1))
          .statusCode,

        200
      );
    }

    /* ----------------------------------------------------------------------
       ACTIVATE SPONSOR AND NINE RECRUITS
    ---------------------------------------------------------------------- */

    for (let n = 1; n <= 10; n++) {
      await f.activate(n);
    }

    assert.equal(
      (await f.profile(1))
        .earnings.bonusCents,

      0
    );

    /* ----------------------------------------------------------------------
       ACTIVATE TENTH QUALIFYING RECRUIT
    ---------------------------------------------------------------------- */

    await f.activate(11);

    const a =
      await f.profile(1);

    assert.equal(
      a.earnings.directCents,
      7000
    );

    assert.equal(
      a.earnings.bonusCents,
      10000
    );

    assert.equal(
      a.earnings.lifetimeCents,
      17000
    );
  }
);

/* ==========================================================================
   TEST 5 — DUPLICATE REFERRALS AND SPONSOR PERMANENCE
============================================================================ */

test(
  "referral retries remain idempotent and a sponsor cannot be replaced",

  async () => {
    const f = fixture();

    const requestId =
      id(800);

    assert.equal(
      (await f.link(2, 1, requestId))
        .body.linked,

      true
    );

    assert.equal(
      (await f.link(2, 1, requestId))
        .body.duplicate,

      true
    );

    assert.equal(
      f.rpcCalls(),
      1
    );

    assert.equal(
      (await f.link(2, 3, requestId))
        .body.code,

      "TESTING_REQUEST_CONFLICT"
    );

    assert.equal(
      (await f.link(2, 3))
        .body.code,

      "REFERRAL_SPONSOR_PERMANENT"
    );

    assert.equal(
      f.tables.clr_referral_links.length,
      1
    );

    assert.equal(
      (await f.profile(2))
        .sponsor.id,

      id(1)
    );
  }
);

/* ==========================================================================
   TEST 6 — REFERRAL RELATIONSHIP VALIDATION
============================================================================ */

test(
  "self referrals, cycles, outside accounts and archived scenarios are rejected",

  async () => {
    const f = fixture();

    /* ----------------------------------------------------------------------
       SELF-REFERRAL
    ---------------------------------------------------------------------- */

    assert.equal(
      (await f.link(1, 1))
        .body.code,

      "REFERRAL_CYCLE_NOT_ALLOWED"
    );

    /* ----------------------------------------------------------------------
       ACCOUNT OUTSIDE TEST SCENARIO
    ---------------------------------------------------------------------- */

    assert.equal(
      (await f.link(2, 99))
        .statusCode,

      404
    );

    assert.equal(
      f.rpcCalls(),
      0
    );

    /* ----------------------------------------------------------------------
       CREATE VALID RELATIONSHIPS
    ---------------------------------------------------------------------- */

    assert.equal(
      (await f.link(2, 1))
        .statusCode,

      200
    );

    assert.equal(
      (await f.link(3, 2))
        .statusCode,

      200
    );

    /* ----------------------------------------------------------------------
       PREVENT CIRCULAR REFERRAL RELATIONSHIPS
    ---------------------------------------------------------------------- */

    assert.equal(
      (await f.link(1, 3))
        .body.code,

      "REFERRAL_CYCLE_NOT_ALLOWED"
    );

    assert.equal(
      f.tables.clr_referral_links.length,
      2
    );

    /* ----------------------------------------------------------------------
       ARCHIVED SCENARIO
    ---------------------------------------------------------------------- */

    f.tables
      .clr_testing_scenarios[0]
      .status = "archived";

    assert.equal(
      (await f.link(4, 1))
        .statusCode,

      409
    );

    assert.equal(
      f.tables.clr_referral_links.length,
      2
    );
  }
);