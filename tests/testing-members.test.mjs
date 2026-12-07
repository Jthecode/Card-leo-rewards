// File 141 — tests/testing-members.test.mjs
// Run: node --test tests/testing-members.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import {
  createTestingMembersService
} from "../lib/testing-members.js";

import {
  createTestingMembersHandler
} from "../api/admin/testing-members.js";

import {
  AdminAuthError
} from "../lib/admin-auth.js";

const scenarioId =
  "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";

const otherScenarioId =
  "cccccccc-cccc-4ccc-accc-cccccccccccc";

const owner =
  "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";

const project =
  "aaaaaaaaaaaaaaaaaaaa";

const origin =
  "https://stage.example.invalid";

const env = {
  CARDLEO_TESTING_ENABLED: "true",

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
  slotNumber = 1,
  overrides = {}
) {
  return {
    slotNumber,

    firstName:
      "Test",

    lastName:
      `Member ${slotNumber}`,

    state:
      "FL",

    membershipType:
      "regular",

    password:
      `FixturePassword123!${slotNumber}`,

    ...overrides
  };
}

/* ==========================================================================
   ISOLATED DATABASE FIXTURE
============================================================================ */

function fixture() {
  const tables = {
    clr_testing_scenarios: [],
    signups: [],
    clr_testing_members: [],
    clr_testing_events: []
  };

  let administrator = owner;

  let failedTable = null;

  class Query {
    constructor(table) {
      assert.ok(
        Object.hasOwn(tables, table),
        `Unexpected table: ${table}`
      );

      this.table = table;
      this.filters = [];
    }

    select(columns) {
      this.columns = columns;
      return this;
    }

    eq(key, value) {
      this.filters.push([key, value]);
      return this;
    }

    insert(value) {
      this.pending = value;
      return this;
    }

    order(key) {
      this.orderKey = key;
      return this;
    }

    limit(value) {
      this.maximum = value;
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

      if (this.pending) {
        if (failedTable === this.table) {
          failedTable = null;

          return {
            error: {
              code: "FIXTURE_FAILURE"
            }
          };
        }

        const value =
          this.pending;

        const duplicate =
          rows.some(row => {
            if (
              this.table ===
              "clr_testing_members"
            ) {
              return (
                row.signup_id ===
                  value.signup_id ||

                (
                  row.scenario_id ===
                    value.scenario_id &&

                  row.slot_number ===
                    value.slot_number
                )
              );
            }

            if (
              this.table ===
              "clr_testing_events"
            ) {
              return (
                row.scenario_id ===
                  value.scenario_id &&

                row.request_key ===
                  value.request_key
              );
            }

            return row.id === value.id;
          });

        if (duplicate) {
          return {
            error: {
              code: "23505"
            }
          };
        }

        const data = {
          ...value
        };

        if (
          this.table ===
          "clr_testing_scenarios"
        ) {
          data.status = "active";
        }

        rows.push(data);

        return {
          data
        };
      }

      let matches =
        rows.filter(row =>
          this.filters.every(
            ([key, value]) =>
              row[key] === value
          )
        );

      if (this.orderKey) {
        matches.sort(
          (a, b) =>
            a[this.orderKey] -
            b[this.orderKey]
        );
      }

      matches =
        matches.slice(
          0,
          this.maximum
        );

      if (
        this.table ===
          "clr_testing_members" &&

        this.columns?.includes(
          "member:signups"
        )
      ) {
        matches =
          matches.map(row => ({
            ...row,

            member:
              tables.signups.find(
                signup =>
                  signup.id === row.signup_id
              ) ?? null
          }));
      }

      return {
        data:
          this.one
            ? matches[0] ?? null
            : matches
      };
    }

    then(resolve, reject) {
      return Promise.resolve()
        .then(() => this.execute())
        .then(resolve, reject);
    }
  }

  const client = {
    from:
      table => new Query(table)
  };

  const authenticate = async () => {
    if (!administrator) {
      throw new AdminAuthError(
        401,
        "ADMIN_LOGIN_REQUIRED",
        "Sign in."
      );
    }

    return {
      admin: {
        userId: administrator
      },

      client,

      configuration: {
        siteOrigin: origin
      }
    };
  };

  const service =
    createTestingMembersService({
      authenticate
    });

  const handler =
    createTestingMembersHandler({
      service,
      authenticate,
      env,

      rateLimit:
        () => ({
          allowed: true
        })
    });

  /* ------------------------------------------------------------------------
     MOCK ADMINISTRATOR REQUEST
  ------------------------------------------------------------------------ */

  async function request(
    method,
    body,
    query = {}
  ) {
    const res = {
      headers: {},

      setHeader(key, value) {
        this.headers[key] = value;
      },

      end(value) {
        this.body = JSON.parse(value);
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

  return {
    tables,

    service,

    request,

    setAdministrator(value) {
      administrator = value;
    },

    failNextInsert(table) {
      failedTable = table;
    },

    async start(id = scenarioId) {
      return service.createScenario(
        {},

        {
          scenarioId: id,
          name: "QA"
        }
      );
    },

    async create(
      members,
      id = scenarioId
    ) {
      return service.createMembers(
        {},

        {
          scenarioId: id,
          members
        }
      );
    },

    async list(id = scenarioId) {
      return service.listMembers(
        {},

        {
          scenarioId: id
        }
      );
    }
  };
}

/* ==========================================================================
   ERROR ASSERTION
============================================================================ */

const hasStatus =
  status =>
    error =>
      error.status === status;

/* ==========================================================================
   TEST 1 — SCENARIO CREATION
============================================================================ */

test(
  "creates an owned scenario and safely retries the same scenario",

  async () => {
    const f = fixture();

    assert.equal(
      (await f.start()).duplicate,
      false
    );

    assert.equal(
      (await f.start()).duplicate,
      true
    );

    assert.equal(
      f.tables.clr_testing_scenarios.length,
      1
    );

    await assert.rejects(
      f.service.createScenario(
        {},

        {
          scenarioId,
          name: "Different"
        }
      ),

      hasStatus(409)
    );
  }
);

/* ==========================================================================
   TEST 2 — CREATE 50 INDIVIDUAL MEMBER ACCOUNTS
============================================================================ */

test(
  "creates 50 distinct pending accounts through the administrator API",

  async () => {
    const f = fixture();

    await f.start();

    const members =
      Array.from(
        {
          length: 50
        },

        (_, index) =>
          member(index + 1)
      );

    const response =
      await f.request(
        "POST",

        {
          action: "create_members",
          scenarioId,
          members
        }
      );

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.simulated,
      true
    );

    assert.equal(
      response.body.count,
      50
    );

    assert.equal(
      f.tables.signups.length,
      50
    );

    assert.equal(
      f.tables.clr_testing_members.length,
      50
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      50
    );

    const profiles =
      response.body.members.map(
        item => item.member
      );

    /* ----------------------------------------------------------------------
       VERIFY UNIQUE MEMBER IDENTITIES
    ---------------------------------------------------------------------- */

    for (const field of [
      "id",
      "email",
      "referralCode"
    ]) {
      assert.equal(
        new Set(
          profiles.map(
            profile => profile[field]
          )
        ).size,

        50
      );
    }

    /* ----------------------------------------------------------------------
       VERIFY EVERY MEMBER PROFILE
    ---------------------------------------------------------------------- */

    for (
      const [index, profile]
      of profiles.entries()
    ) {
      assert.equal(
        profile.slotNumber,
        index + 1
      );

      assert.equal(
        profile.scenarioId,
        scenarioId
      );

      assert.equal(
        profile.email,
        `member-${profile.id}@cardleo-test.invalid`
      );

      assert.equal(
        profile.status,
        "pending"
      );

      assert.equal(
        profile.simulated,
        true
      );

      assert.equal(
        profile.loginUrl,
        `${origin}/login.html`
      );

      const row =
        f.tables.signups[index];

      assert.equal(
        row.source,
        "testing-center"
      );

      assert.equal(
        row.portal_user_id,
        null
      );

      assert.equal(
        row.password_hash,

        createHash("sha256")
          .update(members[index].password)
          .digest("hex")
      );

      assert.equal(
        row.payment_status,
        undefined
      );

      assert.equal(
        row.stripe_customer_id,
        undefined
      );

      /* --------------------------------------------------------------------
         PASSWORD REDACTION
      -------------------------------------------------------------------- */

      assert.equal(
        JSON.stringify(response.body)
          .includes(row.password_hash),

        false
      );

      assert.equal(
        JSON.stringify(response.body)
          .includes(members[index].password),

        false
      );
    }

    /* ----------------------------------------------------------------------
       VERIFY MEMBER LIST
    ---------------------------------------------------------------------- */

    const list =
      await f.request(
        "GET",

        null,

        {
          scenarioId
        }
      );

    assert.equal(
      list.statusCode,
      200
    );

    assert.deepEqual(
      list.body.members,
      profiles
    );
  }
);

/* ==========================================================================
   TEST 3 — DUPLICATE ACCOUNT PREVENTION
============================================================================ */

test(
  "same slot and credentials are idempotent; different credentials conflict",

  async () => {
    const f = fixture();

    await f.start();

    const first =
      await f.create([
        member()
      ]);

    const retry =
      await f.create([
        member()
      ]);

    assert.equal(
      retry.members[0].duplicate,
      true
    );

    assert.deepEqual(
      retry.members[0].member,
      first.members[0].member
    );

    await assert.rejects(
      f.create([
        member(
          1,

          {
            password:
              "DifferentPassword123!"
          }
        )
      ]),

      hasStatus(409)
    );

    assert.equal(
      f.tables.signups.length,
      1
    );

    assert.equal(
      f.tables.clr_testing_members.length,
      1
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      1
    );
  }
);

/* ==========================================================================
   TEST 4 — ACCOUNT INPUT AND BATCH VALIDATION
============================================================================ */

test(
  "rejects invalid batches before creating any member",

  async () => {
    const f = fixture();

    await f.start();

    for (const members of [
      [],

      Array.from(
        {
          length: 51
        },

        (_, index) =>
          member(index + 1)
      ),

      [
        member(),
        member()
      ],

      [
        member(),

        member(
          2,

          {
            password: "weak"
          }
        )
      ],

      [
        member(0)
      ],

      [
        member(501)
      ],

      [
        member(
          1,

          {
            membershipType: "vip"
          }
        )
      ],

      [
        member(
          1,

          {
            state: "XX"
          }
        )
      ],

      [
        member(
          1,

          {
            email: "real@example.com"
          }
        )
      ]
    ]) {
      await assert.rejects(
        f.create(members),
        hasStatus(400)
      );
    }

    assert.equal(
      f.tables.signups.length,
      0
    );

    assert.equal(
      f.tables.clr_testing_members.length,
      0
    );

    assert.equal(
      f.tables.clr_testing_events.length,
      0
    );
  }
);

/* ==========================================================================
   TEST 5 — REGULAR MEMBERS, FOUNDERS AND SCENARIO SEPARATION
============================================================================ */

test(
  "keeps identical slots distinct across scenarios and supports founders",

  async () => {
    const f = fixture();

    await f.start();

    await f.start(
      otherScenarioId
    );

    const regular =
      (
        await f.create([
          member()
        ])
      ).members[0].member;

    const founder =
      (
        await f.create(
          [
            member(
              1,

              {
                membershipType:
                  "founder"
              }
            )
          ],

          otherScenarioId
        )
      ).members[0].member;

    assert.notEqual(
      regular.id,
      founder.id
    );

    assert.equal(
      founder.membershipType,
      "founder"
    );

    assert.equal(
      f.tables.signups[1].signup_page,
      "founders.html"
    );

    assert.deepEqual(
      (await f.list()).members,
      [regular]
    );

    assert.deepEqual(
      (
        await f.list(otherScenarioId)
      ).members,

      [founder]
    );
  }
);

/* ==========================================================================
   TEST 6 — ADMINISTRATOR AUTHENTICATION AND SCENARIO OWNERSHIP
============================================================================ */

test(
  "requires administrator authentication and scenario ownership",

  async () => {
    const f = fixture();

    await f.start();

    f.setAdministrator(
      otherScenarioId
    );

    await assert.rejects(
      f.create([
        member()
      ]),

      hasStatus(404)
    );

    await assert.rejects(
      f.list(),
      hasStatus(404)
    );

    f.setAdministrator(null);

    const response =
      await f.request(
        "POST",

        {
          action:
            "create_members",

          scenarioId,

          members: [
            member()
          ]
        }
      );

    assert.equal(
      response.statusCode,
      401
    );

    assert.equal(
      f.tables.signups.length,
      0
    );
  }
);

/* ==========================================================================
   TEST 7 — ARCHIVED SCENARIOS
============================================================================ */

test(
  "archived scenarios prevent member creation",

  async () => {
    const f = fixture();

    await f.start();

    f.tables
      .clr_testing_scenarios[0]
      .status = "archived";

    await assert.rejects(
      f.create([
        member()
      ]),

      hasStatus(409)
    );

    assert.equal(
      f.tables.signups.length,
      0
    );
  }
);

/* ==========================================================================
   TEST 8 — PARTIAL ACCOUNT CREATION AND RETRY RECOVERY
============================================================================ */

test(
  "retry completes partial creation without duplicate records",

  async () => {
    for (const table of [
      "clr_testing_members",
      "clr_testing_events"
    ]) {
      const f = fixture();

      await f.start();

      f.failNextInsert(table);

      await assert.rejects(
        f.create([
          member()
        ]),

        hasStatus(503)
      );

      const result =
        await f.create([
          member()
        ]);

      assert.equal(
        result.count,
        1
      );

      assert.equal(
        f.tables.signups.length,
        1
      );

      assert.equal(
        f.tables.clr_testing_members.length,
        1
      );

      assert.equal(
        f.tables.clr_testing_events.length,
        1
      );
    }
  }
);