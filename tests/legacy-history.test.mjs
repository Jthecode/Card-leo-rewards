// tests/legacy-history.test.mjs
//
// CARD LEO REWARDS
// FILE 79 — HISTORICAL EARNINGS TEST SUITE

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

import {
  createLegacyHistoryHandler,
  summarizeStoredEarnings,
  storedDollarsToCents,
} from "../api/portal/legacy-history.js";

/* ==========================================================
   TEST FIXTURES
========================================================== */

const owner = "10000000-0000-4000-8000-000000000001";
const recruit = "10000000-0000-4000-8000-000000000002";
const address = "legacy-owner@example.invalid";

function fixture() {
  const state = {
    calls: [],
    initialized: 0,

    member: {
      id: owner,
      email: address,
      direct_referral_earnings: 14,
      team_referral_earnings: 1,
      total_referral_earnings: 15,
      reward_balance: 15,
      allowance_balance: 15,
    },

    links: [
      {
        id: recruit,
        first_name: "Historical",
        last_name: "Member",
        status: "approved",
        payment_status: "paid",
        referral_email: address,
        created_at: "2026-07-27T02:54:31.103Z",
        password_hash: "PRIVATE_PASSWORD",
        metadata: {
          secret: "PRIVATE_SECRET",
        },
      },
    ],
  };

  const client = {
    from(table) {
      assert.equal(table, "signups");

      const call = {
        table,
        filters: [],
      };

      state.calls.push(call);

      const q = {
        select(fields, options) {
          call.fields = fields;
          call.options = options;
          return q;
        },

        eq(key, value) {
          call.filters.push([key, value]);
          return q;
        },

        ilike(key, value) {
          call.filters.push([key, value]);
          return q;
        },

        neq(key, value) {
          call.filters.push([key, value]);
          return q;
        },

        order(key, value) {
          call.order = [key, value];
          return q;
        },

        range(a, b) {
          call.range = [a, b];
          return q;
        },

        maybeSingle() {
          call.single = true;
          return q;
        },

        abortSignal() {
          return q;
        },

        then(resolve, reject) {
          if (state.hang) {
            return new Promise(() => {}).then(
              resolve,
              reject
            );
          }

          if (
            state.failAll ||
            (
              state.failLinks &&
              call.fields.startsWith(
                "id,first_name"
              )
            )
          ) {
            return Promise.resolve({
              error: {
                message: "PRIVATE_DATABASE",
              },
            }).then(resolve, reject);
          }

          const data = call.single
            ? state.member
            : call.fields === "id"
              ? state.owners || [{ id: owner }]
              : state.links;

          return Promise.resolve({
            data,
            count:
              state.count ??
              state.links.length,
          }).then(resolve, reject);
        },
      };

      return q;
    },
  };

  const options = {
    authenticate: async () => {
      if (state.authError) {
        throw Object.assign(
          Error("PRIVATE_TOKEN"),
          {
            status: state.authError,
          }
        );
      }

      return {
        member: {
          id: owner,
          email: address,
        },

        entitlements: {
          canAccessPortal:
            state.allowed !== false,
        },
      };
    },

    getClient: async () => {
      state.initialized++;
      return client;
    },

    timeoutMs: 20,
  };

  return {
    state,
    options,
  };
}

/* ==========================================================
   MOCK API REQUEST
========================================================== */

async function call(f, req = {}) {
  const res = {
    headers: {},

    setHeader(key, value) {
      this.headers[key] = value;
    },

    status(value) {
      this.statusCode = value;
      return this;
    },

    json(body) {
      this.body = body;
      return this;
    },
  };

  await createLegacyHistoryHandler(
    f.options
  )(
    {
      method: "GET",
      ...req,
    },
    res
  );

  return res;
}

/* ==========================================================
   TEST 1 — HISTORICAL $15 BALANCE
========================================================== */

test(
  "stored $14 direct plus $1 team preserves $15 without duplicate balance fields",
  () => {
    const earnings = summarizeStoredEarnings(
      fixture().state.member
    );

    assert.equal(earnings.totalCents, 1500);

    assert.equal(earnings.directCents, 1400);

    assert.equal(earnings.teamCents, 100);

    assert.equal(
      earnings.breakdownConsistent,
      true
    );

    assert.equal(
      earnings.payableCents,
      null
    );

    assert.equal(
      earnings.storedRewardBalanceCents,
      1500
    );

    assert.equal(
      earnings.storedAllowanceBalanceCents,
      1500
    );
  }
);

/* ==========================================================
   TEST 2 — MONEY INPUT VALIDATION
========================================================== */

test(
  "missing malformed negative fractional-cent and unsafe amounts stay unknown",
  () => {
    const invalidValues = [
      null,
      undefined,
      "",
      " 15 ",
      true,
      -1,
      1.005,
      NaN,
      Infinity,
      "1e3",
      "900719925474099.99",
    ];

    for (const value of invalidValues) {
      assert.equal(
        storedDollarsToCents(value),
        null,
        String(value)
      );
    }

    assert.equal(
      storedDollarsToCents("15.00"),
      1500
    );

    assert.equal(
      storedDollarsToCents(0),
      0
    );

    assert.equal(
      summarizeStoredEarnings({})
        .breakdownConsistent,
      false
    );
  }
);

/* ==========================================================
   TEST 3 — INCONSISTENT HISTORICAL TOTALS
========================================================== */

test(
  "contradictory stored totals remain visible for reconciliation",
  () => {
    const earnings = summarizeStoredEarnings({
      direct_referral_earnings: 14,
      team_referral_earnings: 1,
      total_referral_earnings: 99,
    });

    assert.equal(
      earnings.totalCents,
      9900
    );

    assert.equal(
      earnings.breakdownConsistent,
      false
    );

    assert.equal(
      earnings.payableCents,
      null
    );
  }
);

/* ==========================================================
   TEST 4 — AUTHENTICATED HISTORICAL RECORD
========================================================== */

test(
  "historical record returns $15 and one linked signup",
  async () => {
    const f = fixture();
    const res = await call(f);
    const data = res.body.data;

    assert.equal(res.statusCode, 200);
    assert.equal(data.memberId, owner);

    assert.equal(
      data.earnings.totalCents,
      1500
    );

    assert.equal(
      data.referrals.count,
      1
    );

    assert.equal(
      data.referrals.records[0].signupId,
      recruit
    );

    assert.equal(
      data.financialAuthority,
      false
    );

    assert.equal(
      data.mergedIntoCurrentLedger,
      false
    );

    assert.equal(data.payoutEligible, null);

    assert.equal(
      data.providerFundingVerified,
      false
    );

    assert.equal(
      JSON.stringify(res.body)
        .includes("PRIVATE_"),
      false
    );

    assert.equal(
      f.state.calls[0].filters[0][1],
      owner
    );

    assert.deepEqual(
      f.state.calls[2].filters,
      [
        ["referral_email", address],
        ["id", owner],
      ]
    );
  }
);

/* ==========================================================
   TEST 5 — HTTP METHOD AND MEMBER AUTHENTICATION
========================================================== */

test(
  "invalid methods and unauthorized members cannot initialize database access",
  async () => {
    const cases = [
      [
        () => {},
        { method: "POST" },
        405,
      ],

      [
        (state) => {
          state.authError = 401;
        },
        {},
        401,
      ],

      [
        (state) => {
          state.allowed = false;
        },
        {},
        403,
      ],
    ];

    for (
      const [setup, req, expected]
      of cases
    ) {
      const f = fixture();

      setup(f.state);

      const res = await call(f, req);

      assert.equal(
        res.statusCode,
        expected
      );

      assert.equal(
        f.state.initialized,
        0
      );
    }
  }
);

/* ==========================================================
   TEST 6 — MEMBER IDENTITY PARAMETERS
========================================================== */

test(
  "query identity parameters are rejected before data access",
  async () => {
    const f = fixture();

    const res = await call(f, {
      query: {
        memberId: recruit,
      },
    });

    assert.equal(res.statusCode, 400);

    assert.equal(
      f.state.initialized,
      0
    );
  }
);

/* ==========================================================
   TEST 7 — RECORD OWNERSHIP
========================================================== */

test(
  "owner identity mismatch prevents displaying another member's history",
  async () => {
    const changes = [
      {
        id: recruit,
      },
      {
        email: "other@example.invalid",
      },
    ];

    for (const change of changes) {
      const f = fixture();

      Object.assign(
        f.state.member,
        change
      );

      const res = await call(f);

      assert.equal(res.statusCode, 503);

      assert.equal(
        res.body.data,
        undefined
      );
    }
  }
);

/* ==========================================================
   TEST 8 — DUPLICATE MEMBER EMAILS
========================================================== */

test(
  "ambiguous signup emails preserve earnings and mark referral history unavailable",
  async () => {
    const f = fixture();

    f.state.owners = [
      { id: owner },
      { id: recruit },
    ];

    const data = (await call(f)).body.data;

    assert.equal(
      data.earnings.totalCents,
      1500
    );

    assert.equal(
      data.referrals.status,
      "UNAVAILABLE"
    );

    assert.equal(
      data.referrals.count,
      null
    );

    assert.equal(
      f.state.calls.length,
      2
    );
  }
);

/* ==========================================================
   TEST 9 — REFERRAL QUERY FAILURE
========================================================== */

test(
  "referral query failure preserves historical earnings",
  async () => {
    const f = fixture();

    f.state.failLinks = true;

    const res = await call(f);

    assert.equal(res.statusCode, 200);

    assert.equal(
      res.body.data.referrals.count,
      null
    );

    assert.equal(
      res.body.data.earnings.totalCents,
      1500
    );

    assert.equal(
      JSON.stringify(res.body)
        .includes("PRIVATE_"),
      false
    );
  }
);

/* ==========================================================
   TEST 10 — INVALID REFERRAL RECORDS
========================================================== */

test(
  "foreign referral rows self-links and duplicates cannot inflate historical counts",
  async () => {
    const changes = [
      (state) => {
        state.links[0].referral_email =
          "other@example.invalid";
      },

      (state) => {
        state.links[0].id = owner;
      },

      (state) => {
        state.links.push({
          ...state.links[0],
        });
      },
    ];

    for (const change of changes) {
      const f = fixture();

      change(f.state);

      const res = await call(f);

      assert.equal(
        res.body.data.referrals.status,
        "UNAVAILABLE"
      );
    }
  }
);

/* ==========================================================
   TEST 11 — EMPTY REFERRAL HISTORY
========================================================== */

test(
  "zero signup links remains distinct from unavailable history",
  async () => {
    const f = fixture();

    f.state.links = [];

    const data = (await call(f)).body.data;

    assert.equal(
      data.earnings.directCents,
      1400
    );

    assert.equal(
      data.referrals.count,
      0
    );

    assert.equal(
      data.referrals.status,
      "AVAILABLE"
    );
  }
);

/* ==========================================================
   TEST 12 — REFERRAL RECORD LIMIT
========================================================== */

test(
  "bounded referral list preserves total count and identifies truncation",
  async () => {
    const f = fixture();

    f.state.count = 250;

    const data = (await call(f)).body.data;

    assert.equal(
      data.referrals.count,
      250
    );

    assert.equal(
      data.referrals.recordsTruncated,
      true
    );

    assert.deepEqual(
      f.state.calls[2].range,
      [0, 199]
    );
  }
);

/* ==========================================================
   TEST 13 — DATABASE ERRORS AND TIMEOUTS
========================================================== */

test(
  "database failures return safe errors instead of false zero earnings",
  async () => {
    for (
      const flag of ["failAll", "hang"]
    ) {
      const f = fixture();

      f.state[flag] = true;

      const res = await call(f);

      assert.equal(res.statusCode, 503);

      assert.equal(
        res.body.data,
        undefined
      );

      assert.equal(
        JSON.stringify(res.body)
          .includes("PRIVATE_"),
        false
      );
    }
  }
);

/* ==========================================================
   TEST 14 — PRIVATE CACHE HEADERS
========================================================== */

test(
  "historical data responses prohibit shared caching",
  async () => {
    const res = await call(fixture());

    assert.match(
      res.headers["Cache-Control"],
      /private.*no-store/
    );

    assert.equal(
      res.headers["Vercel-CDN-Cache-Control"],
      "no-store"
    );

    assert.equal(
      res.headers.Vary,
      "Cookie, Authorization"
    );
  }
);

/* ==========================================================
   LOAD FILE 75 — PORTAL CONTROLLER
========================================================== */

const controllerSource = await readFile(
  new URL(
    "../assets/js/portal-legacy-history.js",
    import.meta.url
  ),
  "utf8"
);

/* ==========================================================
   MOCK BROWSER ENVIRONMENT
========================================================== */

function browser(
  payload,
  responseOK = true
) {
  const events = {};

  const nodes = new Map();

  const requests = [];

  function node() {
    return {
      hidden: true,
      dataset: {},
      style: {},
      children: [],
      textContent: "",

      append(element) {
        this.children.push(element);
      },

      replaceChildren() {
        this.children = [];
      },

      addEventListener() {},
    };
  }

  const panel = node();

  nodes.set(
    "legacyHistoryPanel",
    panel
  );

  const historicalIds = [
    "legacyHistoricalTotal",
    "legacyHistoricalDirect",
    "legacyHistoricalTeam",
    "legacyHistoricalBalance",
  ];

  for (const id of historicalIds) {
    nodes.set(id, node());
  }

  const document = {
    hidden: false,

    readyState: "complete",

    getElementById(id) {
      return nodes.get(id);
    },

    createElement: node,

    addEventListener(key, callback) {
      events[key] = callback;
    },
  };

  vm.runInNewContext(
    controllerSource,
    {
      document,

      window: {
        addEventListener(key, callback) {
          events[key] = callback;
        },
      },

      AbortController,
      Intl,
      setTimeout,
      clearTimeout,

      fetch: async (url, options) => {
        requests.push({
          url,
          options,
        });

        return {
          ok: responseOK,

          headers: {
            get() {
              return "application/json";
            },
          },

          json: async () => payload,
        };
      },
    }
  );

  const text = (element) =>
    [
      element.textContent,

      ...element.children.map(text),
    ].join(" ");

  return {
    panel,
    nodes,
    events,
    requests,

    text() {
      return text(panel);
    },
  };
}

/* ==========================================================
   TEST 15 — HISTORICAL DASHBOARD RENDERING
========================================================== */

test(
  "historical panel displays $15 with correct direct and team amounts",
  async () => {
    const payload = (
      await call(fixture())
    ).body;

    const b = browser(payload);

    await new Promise(
      (resolve) => setImmediate(resolve)
    );

    assert.equal(
      b.panel.hidden,
      false
    );

    assert.match(
      b.text(),
      /\$15\.00/
    );

    assert.match(
      b.text(),
      /signup links: 1/
    );

    assert.match(
      b.text(),
      /Historical Member/
    );

    assert.match(
      b.text(),
      /not been added to your current balance/
    );

    assert.equal(
      b.nodes.get("legacyHistoricalTotal")
        .textContent,
      "Historical: $15.00"
    );

    assert.equal(
      b.nodes.get("legacyHistoricalDirect")
        .textContent,
      "Historical: $14.00"
    );

    assert.equal(
      b.nodes.get("legacyHistoricalTeam")
        .textContent,
      "Historical: $1.00"
    );

    assert.equal(
      b.requests.length,
      1
    );

    assert.equal(
      b.requests[0].options.method,
      "GET"
    );

    b.events["cardleo:auth-failed"]();

    assert.equal(
      b.panel.hidden,
      true
    );

    assert.equal(
      b.text().trim(),
      ""
    );

    assert.equal(
      b.nodes.get("legacyHistoricalTotal")
        .hidden,
      true
    );
  }
);

/* ==========================================================
   TEST 16 — HISTORY LOADING ERROR
========================================================== */

test(
  "history loading errors do not display a false zero balance",
  async () => {
    const b = browser({}, false);

    await new Promise(
      (resolve) => setImmediate(resolve)
    );

    assert.match(
      b.text(),
      /could not be loaded/
    );

    assert.doesNotMatch(
      b.text(),
      /\$0\.00/
    );
  }
);

/* ==========================================================
   TEST 17 — FILES 76, 77 AND 78 INTEGRATION
========================================================== */

test(
  "all three portal pages contain exactly one historical panel and controller",
  async () => {
    const pages = [
      "index",
      "rewards",
      "leaderboard",
    ];

    for (const page of pages) {
      const html = await readFile(
        new URL(
          `../portal/${page}.html`,
          import.meta.url
        ),
        "utf8"
      );

      assert.equal(
        (
          html.match(
            /id="legacyHistoryPanel"/g
          ) || []
        ).length,
        1
      );

      assert.equal(
        (
          html.match(
            /src="\/assets\/js\/portal-legacy-history\.js"/g
          ) || []
        ).length,
        1
      );
    }
  }
);