// File 144 — tests/testing-isolation.test.mjs
// Card Leo Rewards — Testing Environment Isolation
//
// Run:
// node --test tests/testing-isolation.test.mjs
//
// All credentials, accounts and database responses
// are local fixtures.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  requireTestingEnvironment
} from "../lib/testing-config.js";

import {
  createTestingAdminAuth
} from "../lib/admin-auth.js";

import {
  createTestingMembersHandler
} from "../api/admin/testing-members.js";

import {
  createTestingReferralsHandler
} from "../api/admin/testing-referrals.js";

import {
  createTestingPaymentsHandler
} from "../api/admin/testing-payments.js";

import {
  createTestingMembershipsHandler
} from "../api/admin/testing-memberships.js";

import {
  createTestingPayoutsHandler
} from "../api/admin/testing-payouts.js";

import {
  createTestingResetHandler
} from "../api/admin/testing-reset.js";

import {
  createSignupHandler
} from "../api/signup.js";

import {
  createLoginHandler
} from "../api/auth/login.js";

/* ==========================================================================
   ENVIRONMENT CONFIGURATION
============================================================================ */

const stageRef =
  "aaaaaaaaaaaaaaaaaaaa";

const productionRef =
  "bbbbbbbbbbbbbbbbbbbb";

const stageOrigin =
  "https://stage.example.invalid";

const productionOrigin =
  "https://www.cardleorewards.com";

const memberId =
  "00000000-0000-4000-8000-000000000001";

const scenarioId =
  "00000000-0000-4000-8000-000000000002";

const password =
  "FixturePassword123!";

/* ==========================================================================
   STAGING ENVIRONMENT
============================================================================ */

const stage = {
  CARDLEO_TESTING_ENABLED:
    "true",

  CARDLEO_TEST_SUPABASE_PROJECT_REF:
    stageRef,

  CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF:
    productionRef,

  SUPABASE_URL:
    `https://${stageRef}.supabase.co`,

  SUPABASE_SERVICE_ROLE_KEY:
    "fixture",

  CARDLEO_TEST_SITE_URL:
    stageOrigin,

  CARDLEO_SITE_URL:
    stageOrigin
};

/* ==========================================================================
   PRODUCTION ENVIRONMENT
============================================================================ */

const production = {
  ...stage,

  CARDLEO_TESTING_ENABLED:
    "false",

  SUPABASE_URL:
    `https://${productionRef}.supabase.co`,

  CARDLEO_SITE_URL:
    productionOrigin
};

/* ==========================================================================
   TEST DEPENDENCIES
============================================================================ */

const rateLimit =
  () => ({
    allowed: true
  });

const logger = {
  start() {},
  success() {},
  error() {}
};

const rejectCode =
  code =>
    error =>
      error.code === code;

const unexpected =
  () =>
    assert.fail(
      "Unexpected external operation"
    );

/* ==========================================================================
   DATABASE CONFIGURATION FIXTURE
============================================================================ */

function configurationClient(
  testing = {},
  finance = {}
) {
  const tables = {
    clr_testing_configuration: {
      id: 1,

      enabled: true,

      project_reference:
        stageRef,

      ...testing
    },

    clr_program_configuration: {
      id: 1,

      expected_stripe_livemode:
        false,

      payouts_enabled:
        false,

      ...finance
    }
  };

  return {
    from(table) {
      assert.ok(
        Object.hasOwn(
          tables,
          table
        )
      );

      return {
        select() {
          return this;
        },

        eq(key, value) {
          assert.equal(
            key,
            "id"
          );

          assert.equal(
            value,
            1
          );

          return this;
        },

        async maybeSingle() {
          return {
            data:
              tables[table]
          };
        }
      };
    }
  };
}

/* ==========================================================================
   API REQUEST FIXTURE
============================================================================ */

async function request(
  handler,

  {
    method = "GET",
    body = null,
    origin = stageOrigin,
    headers = {}
  } = {}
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

      query:
        method === "GET"
          ? { scenarioId }
          : {},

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
   INTERACTIVE TESTING ENDPOINTS
============================================================================ */

const routes = [
  [
    "members",
    createTestingMembersHandler
  ],

  [
    "referrals",
    createTestingReferralsHandler
  ],

  [
    "payments",
    createTestingPaymentsHandler
  ],

  [
    "memberships",
    createTestingMembershipsHandler
  ],

  [
    "payouts",
    createTestingPayoutsHandler
  ],

  [
    "reset",
    createTestingResetHandler
  ]
];

/* ==========================================================================
   TEST 1 — PRODUCTION DATABASE ISOLATION
============================================================================ */

test(
  "production and mixed staging configuration are rejected before database initialization",

  async () => {
    for (
      const [env, code]
      of [
        [
          production,

          "TESTING_DISABLED"
        ],

        [
          {
            ...stage,

            SUPABASE_URL:
              production.SUPABASE_URL
          },

          "TESTING_DATABASE_MISMATCH"
        ],

        [
          {
            ...stage,

            NEXT_PUBLIC_SUPABASE_URL:
              production.SUPABASE_URL
          },

          "TESTING_DATABASE_MISMATCH"
        ],

        [
          {
            ...stage,

            CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF:
              stageRef
          },

          "TESTING_PROJECT_INVALID"
        ],

        [
          {
            ...stage,

            CARDLEO_SITE_URL:
              productionOrigin
          },

          "TESTING_SITE_MISMATCH"
        ],

        [
          {
            ...stage,

            CARDLEO_TEST_SITE_URL:
              productionOrigin,

            CARDLEO_SITE_URL:
              productionOrigin
          },

          "TESTING_SITE_MISMATCH"
        ]
      ]
    ) {
      await assert.rejects(
        requireTestingEnvironment({
          env,

          createDatabaseClient:
            unexpected
        }),

        rejectCode(code)
      );
    }
  }
);

/* ==========================================================================
   TEST 2 — EXTERNAL PROVIDER CONFIGURATION
============================================================================ */

test(
  "live Stripe and configured external providers prevent testing initialization",

  async () => {
    for (
      const [fields, code]
      of [
        [
          {
            STRIPE_SECRET_KEY:
              "sk_live_fixture"
          },

          "TESTING_STRIPE_MODE_INVALID"
        ],

        ...[
          "ACCESS_AMT_API_TOKEN",

          "ACCESS_OFFERS_API_TOKEN",

          "ACCESS_TRAVEL_API_KEY",

          "LITHIC_API_KEY",

          "RESEND_API_KEY"
        ].map(
          key => [
            {
              [key]: "fixture"
            },

            "TESTING_EXTERNAL_PROVIDER_CONFIGURED"
          ]
        ),

        [
          {
            LITHIC_ENABLED:
              "true"
          },

          "TESTING_EXTERNAL_PROVIDER_CONFIGURED"
        ],

        [
          {
            ACCESS_AMT_ENABLED:
              "true"
          },

          "TESTING_EXTERNAL_PROVIDER_CONFIGURED"
        ]
      ]
    ) {
      await assert.rejects(
        requireTestingEnvironment({
          env: {
            ...stage,
            ...fields
          },

          createDatabaseClient:
            unexpected
        }),

        rejectCode(code)
      );
    }
  }
);

/* ==========================================================================
   TEST 3 — DATABASE TESTING CONFIGURATION
============================================================================ */

test(
  "database must explicitly enable the correct project and disable live payouts",

  async () => {
    for (
      const [testing, finance, code]
      of [
        [
          {
            enabled: false
          },

          {},

          "TESTING_DATABASE_DISABLED"
        ],

        [
          {
            project_reference:
              productionRef
          },

          {},

          "TESTING_DATABASE_DISABLED"
        ],

        [
          {},

          {
            payouts_enabled:
              true
          },

          "TESTING_FINANCE_MODE_INVALID"
        ],

        [
          {},

          {
            expected_stripe_livemode:
              true
          },

          "TESTING_FINANCE_MODE_INVALID"
        ]
      ]
    ) {
      await assert.rejects(
        requireTestingEnvironment({
          env:
            stage,

          createDatabaseClient:
            () =>
              configurationClient(
                testing,
                finance
              )
        }),

        rejectCode(code)
      );
    }

    /* ----------------------------------------------------------------------
       VERIFY CORRECT STAGING CONFIGURATION
    ---------------------------------------------------------------------- */

    const verified =
      await requireTestingEnvironment({
        env:
          stage,

        createDatabaseClient(url) {
          assert.equal(
            url,
            stage.SUPABASE_URL
          );

          return configurationClient();
        }
      });

    assert.equal(
      verified.configuration.projectReference,
      stageRef
    );

    assert.equal(
      verified.configuration.stripeMode,
      "test"
    );
  }
);

/* ==========================================================================
   TEST 4 — PRODUCTION TESTING API RESTRICTIONS
============================================================================ */

test(
  "every interactive administrator endpoint rejects production configuration",

  async () => {
    for (const [name, factory] of routes) {
      let calls = 0;

      const handler =
        factory({
          env:
            production,

          rateLimit,

          authenticate:
            async () => {
              calls++;

              return unexpected();
            },

          service: {
            createScenario:
              unexpected,

            createMembers:
              unexpected,

            listMembers:
              unexpected
          }
        });

      for (const method of ["GET", "POST"]) {
        const res =
          await request(
            handler,

            {
              method,

              body: {},

              origin:
                productionOrigin
            }
          );

        assert.equal(
          res.statusCode,
          503,
          name
        );

        assert.equal(
          res.body.code,
          "TESTING_DISABLED",
          name
        );
      }

      assert.equal(
        calls,
        0,
        name
      );
    }
  }
);

/* ==========================================================================
   TEST 5 — STAGING ADMINISTRATOR AUTHORIZATION
============================================================================ */

test(
  "testing administrator authorization checks verified staging account permissions",

  async () => {
    const user = {
      id:
        memberId,

      email:
        "qa@example.invalid",

      email_confirmed_at:
        "2026-01-01"
    };

    let role = {
      profile_id:
        user.id,

      can_manage_members:
        true,

      can_manage_rewards:
        true,

      can_manage_referrals:
        true,

      can_view_audit_logs:
        true
    };

    const configClient =
      configurationClient();

    const db = {
      ...configClient,

      auth: {
        async getUser() {
          return {
            data: {
              user
            }
          };
        }
      },

      from(table) {
        if (table !== "admin_roles") {
          return configClient.from(
            table
          );
        }

        return {
          select() {
            return this;
          },

          eq(key, value) {
            assert.equal(
              key,
              "profile_id"
            );

            assert.equal(
              value,
              user.id
            );

            return this;
          },

          maybeSingle() {
            return this;
          },

          async abortSignal() {
            return {
              data:
                role
            };
          }
        };
      }
    };

    const authenticate =
      createTestingAdminAuth({
        env:
          stage,

        verifyEnvironment:
          options =>
            requireTestingEnvironment({
              ...options,

              createDatabaseClient:
                () => db
            })
      });

    const req = {
      headers: {
        authorization:
          "Bearer fixture-admin-session"
      }
    };

    /* ----------------------------------------------------------------------
       VALID ADMINISTRATOR
    ---------------------------------------------------------------------- */

    assert.equal(
      (await authenticate(req))
        .admin.userId,

      user.id
    );

    /* ----------------------------------------------------------------------
       INSUFFICIENT ADMINISTRATOR PERMISSIONS
    ---------------------------------------------------------------------- */

    role = {
      ...role,

      can_manage_referrals:
        false
    };

    await assert.rejects(
      authenticate(req),

      error =>
        error.status === 403
    );

    /* ----------------------------------------------------------------------
       MISSING ADMINISTRATOR AUTHENTICATION
    ---------------------------------------------------------------------- */

    await assert.rejects(
      authenticate({
        headers: {}
      }),

      error =>
        error.status === 401
    );
  }
);

/* ==========================================================================
   TEST 6 — PUBLIC SIGNUP SEPARATION
============================================================================ */

test(
  "public signup rejects reserved identities in production and ordinary signup in staging",

  async () => {
    const body = {
      firstName:
        "Fixture",

      lastName:
        "Member",

      email:
        "member@example.invalid",

      state:
        "FL",

      password,

      confirmPassword:
        password,

      agreed:
        true
    };

    const options = {
      rateLimit,

      logger,

      getClient:
        unexpected
    };

    const live =
      createSignupHandler({
        ...options,

        env:
          production
      });

    const qa =
      createSignupHandler({
        ...options,

        env:
          stage
      });

    /* ----------------------------------------------------------------------
       RESERVED TEST IDENTITIES IN PRODUCTION
    ---------------------------------------------------------------------- */

    for (const fields of [
      {
        source:
          "testing-center"
      },

      {
        email:
          `member-${memberId}@cardleo-test.invalid`
      }
    ]) {
      const res =
        await request(
          live,

          {
            method:
              "POST",

            origin:
              productionOrigin,

            body: {
              ...body,
              ...fields
            }
          }
        );

      assert.equal(
        res.body.code,

        "RESERVED_TEST_IDENTITY"
      );
    }

    /* ----------------------------------------------------------------------
       ORDINARY SIGNUP IN STAGING
    ---------------------------------------------------------------------- */

    const res =
      await request(
        qa,

        {
          method:
            "POST",

          body
        }
      );

    assert.equal(
      res.body.code,

      "TESTING_SIGNUP_REQUIRES_ADMIN"
    );
  }
);

/* ==========================================================================
   MEMBER LOGIN FIXTURE
============================================================================ */

function loginFixture(
  env,
  synthetic = false
) {
  const row = {
    id:
      memberId,

    email:
      synthetic
        ? `member-${memberId}@cardleo-test.invalid`
        : "member@example.invalid",

    source:
      synthetic
        ? "testing-center"
        : "website-signup",

    signup_page:
      "signup.html",

    status:
      synthetic
        ? "pending"
        : "approved",

    payment_status:
      synthetic
        ? "pending"
        : "paid",

    membership_status:
      synthetic
        ? "pending"
        : "active",

    password_hash:
      createHash("sha256")
        .update(password)
        .digest("hex"),

    session_token:
      null,

    session_expires_at:
      null
  };

  let writes = 0;

  const tables = {
    signups:
      [row],

    clr_founder_memberships:
      [],

    clr_testing_members: [
      {
        signup_id:
          memberId,

        scenario_id:
          scenarioId
      }
    ],

    clr_testing_scenarios: [
      {
        id:
          scenarioId,

        status:
          "active"
      }
    ]
  };

  const client = {
    from(table) {
      assert.ok(
        Object.hasOwn(
          tables,
          table
        )
      );

      let filters = [];

      let one = false;

      let patch;

      const query = {
        select() {
          return this;
        },

        eq(key, value) {
          filters.push(
            item =>
              item[key] === value
          );

          return this;
        },

        ilike(key, value) {
          return this.eq(
            key,
            value
          );
        },

        limit() {
          return this;
        },

        maybeSingle() {
          one = true;

          return this;
        },

        update(value) {
          patch = value;

          return this;
        },

        async abortSignal() {
          const matches =
            tables[table].filter(
              item =>
                filters.every(
                  filter =>
                    filter(item)
                )
            );

          if (patch) {
            writes++;

            matches.forEach(
              item =>
                Object.assign(
                  item,
                  patch
                )
            );
          }

          return {
            data:
              structuredClone(
                one
                  ? matches[0] ?? null
                  : matches
              )
          };
        }
      };

      return query;
    }
  };

  /* ------------------------------------------------------------------------
     MEMBER LOGIN HANDLER
  ------------------------------------------------------------------------ */

  const handler =
    createLoginHandler({
      env,

      rateLimit,

      logger,

      getClient:
        async () => client,

      verifyTesting:
        async () => {
          const { configuration } =
            await requireTestingEnvironment({
              env,

              createDatabaseClient:
                () =>
                  configurationClient()
            });

          return {
            configuration,
            client
          };
        },

      fetcher:
        unexpected,

      now:
        () =>
          Date.parse(
            "2026-01-20T00:00:00Z"
          )
    });

  return {
    row,

    writes:
      () => writes,

    login:
      () =>
        request(
          handler,

          {
            method:
              "POST",

            origin:
              env.CARDLEO_SITE_URL,

            body: {
              email:
                row.email,

              password
            }
          }
        )
  };
}

/* ==========================================================================
   TEST 7 — LEGITIMATE PRODUCTION MEMBER LOGIN
============================================================================ */

test(
  "ordinary active member retains paid production login and regular access",

  async () => {
    const f =
      loginFixture(
        production
      );

    const res =
      await f.login();

    assert.equal(
      res.statusCode,
      200
    );

    /* ----------------------------------------------------------------------
       VERIFY ORDINARY MEMBER SESSION
    ---------------------------------------------------------------------- */

    assert.equal(
      res.body.data.simulated,
      false
    );

    assert.equal(
      res.body.data.member.active,
      true
    );

    assert.equal(
      res.body.data.member.benefitsActive,
      true
    );

    assert.equal(
      f.writes(),
      1
    );
  }
);

/* ==========================================================================
   TEST 8 — TEST MEMBER AND PRODUCTION MEMBER SEPARATION
============================================================================ */

test(
  "synthetic members require staging and production accounts cannot use staging login",

  async () => {
    /* ----------------------------------------------------------------------
       VERIFY ENVIRONMENT RESTRICTIONS
    ---------------------------------------------------------------------- */

    for (const f of [
      loginFixture(
        production,
        true
      ),

      loginFixture(
        stage,
        false
      )
    ]) {
      assert.notEqual(
        (await f.login())
          .statusCode,

        200
      );

      assert.equal(
        f.writes(),
        0
      );

      assert.equal(
        f.row.session_token,
        null
      );
    }

    /* ----------------------------------------------------------------------
       VERIFY REGISTERED STAGING MEMBER LOGIN
    ---------------------------------------------------------------------- */

    const f =
      loginFixture(
        stage,
        true
      );

    const res =
      await f.login();

    assert.equal(
      res.statusCode,
      200
    );

    assert.equal(
      res.body.data.simulated,
      true
    );

    assert.equal(
      res.body.data.member.active,
      false
    );

    assert.equal(
      res.body.data.member.benefitsActive,
      false
    );

    /* ----------------------------------------------------------------------
       VERIFY SIMULATED LOGIN DOES NOT CHANGE PAID MEMBERSHIP STATUS
    ---------------------------------------------------------------------- */

    assert.equal(
      f.row.payment_status,
      "pending"
    );

    assert.equal(
      f.row.membership_status,
      "pending"
    );

    assert.equal(
      f.writes(),
      1
    );
  }
);