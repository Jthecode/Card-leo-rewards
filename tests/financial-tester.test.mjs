/**
 * File 71 — tests/financial-tester.test.mjs
 * Run: node --test tests/financial-tester.test.mjs
 * Tests the actual File 64 endpoint and File 4 authorization with mocks.
 * No real Auth, database, Stripe SDK client, payment, payout or email is used.
 * Source snapshot freshness is deliberately not assumed from bundled hashes.
 * After local changes: node scripts/audit-financial-readiness.mjs --write
 * Check snapshot freshness: node scripts/audit-financial-readiness.mjs --check
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFinancialTesterHandler } from '../api/admin/financial-tester.js';
import {
  runFinancialScenarios,
  CONFIRMED_OWNER_RULES,
  OWNER_DECISIONS,
  FINANCIAL_REQUIREMENTS,
} from '../lib/financial-test-scenarios.js';
import sourceReview from '../lib/financial-source-review.js';

const USER = {
  id: '00000000-0000-4000-8000-000000000071',
  email: 'admin@example.test',
  email_confirmed_at: '2026-11-01T00:00:00.000Z',
};

const ROLE = {
  profile_id: USER.id,
  can_manage_rewards: true,
  can_view_audit_logs: true,
};

const CONFIG = {
  id: 1,
  rules_version: '2026-11-22.1',
  financial_processing_enabled: false,
  payouts_enabled: false,
  expected_stripe_livemode: false,
  pool_payout_interval_months: 3,
  first_pool_period_start: '2026-01-01',
  payout_timezone: 'America/New_York',
  cross_state_pool_allocation: { method: 'payer_state' },
  recruit_qualification_policy: { basis: 'first_paid_monthly' },
  missing_sponsor_allocation_policy: { method: 'review' },
  hold_start_policy: { method: 'earned_at' },
};

const TABLES = [
  'signups',
  'clr_program_configuration',
  'clr_founder_seats',
  'clr_founder_reservations',
  'clr_founder_memberships',
  'clr_referral_links',
  'clr_payments',
  'clr_monthly_allocations',
  'clr_recruit_qualifications',
  'clr_reward_awards',
  'clr_pool_periods',
  'clr_pool_state_distributions',
  'clr_financial_adjustments',
  'clr_payout_batches',
  'clr_payout_items',
  'clr_payout_attempts',
  'clr_financial_test_runs',
];

const PRICES = {
  price_activation: {
    id: 'price_activation',
    type: 'one_time',
    active: true,
    livemode: false,
    currency: 'usd',
    unit_amount: 2500,
    billing_scheme: 'per_unit',
    recurring: null,
  },
  price_monthly: {
    id: 'price_monthly',
    type: 'recurring',
    active: true,
    livemode: false,
    currency: 'usd',
    unit_amount: 2000,
    billing_scheme: 'per_unit',
    recurring: { interval: 'month', interval_count: 1 },
  },
  price_founder: {
    id: 'price_founder',
    type: 'one_time',
    active: true,
    livemode: false,
    currency: 'usd',
    unit_amount: 100000,
    billing_scheme: 'per_unit',
    recurring: null,
  },
};

const PRICE_ENV = {
  STRIPE_SECRET_KEY: 'sk_test_mock_only',
  CARDLEO_ACTIVATION_PRICE_ID: 'price_activation',
  CARDLEO_MONTHLY_PRICE_ID: 'price_monthly',
  CARDLEO_FOUNDER_PRICE_ID: 'price_founder',
};

const FLAGS = [
  'readyForProduction',
  'productionVerified',
  'providerVerified',
  'databaseVerified',
  'stripeSandboxExecuted',
  'realPaymentsExecuted',
];

const clone = value => structuredClone(value);

function response() {
  return {
    headers: {},
    statusCode: null,
    body: null,

    setHeader(k, v) {
      this.headers[k] = v;
    },

    status(n) {
      this.statusCode = n;
      return this;
    },

    json(body) {
      this.body = body;
      return this;
    },
  };
}

function fakeClient(options = {}) {
  const calls = [];
  const writes = [];

  const readOnlyFailure = operation => {
    writes.push(operation);
    throw Error('UNEXPECTED_WRITE');
  };

  return {
    calls,
    writes,

    rpc() {
      return readOnlyFailure('rpc');
    },

    auth: {
      async getUser(token) {
        calls.push(['getUser', token]);

        if (options.hangAuth) {
          return new Promise(() => {});
        }

        return {
          data: {
            user: clone(
              Object.hasOwn(options, 'authUser')
                ? options.authUser
                : USER
            ),
          },
          error: options.authError || null,
        };
      },
    },

    from(table) {
      calls.push(['from', table]);

      if (![...TABLES, 'admin_roles'].includes(table)) {
        throw Error('UNEXPECTED_TABLE');
      }

      let single = false;

      const query = {
        select(...args) {
          calls.push(['select', table, ...args]);
          return query;
        },

        eq(key, value) {
          calls.push(['eq', table, key, value]);
          return query;
        },

        maybeSingle() {
          single = true;
          return query;
        },

        limit(value) {
          calls.push(['limit', table, value]);
          return query;
        },

        insert() {
          return readOnlyFailure('insert');
        },

        update() {
          return readOnlyFailure('update');
        },

        upsert() {
          return readOnlyFailure('upsert');
        },

        delete() {
          return readOnlyFailure('delete');
        },

        async abortSignal() {
          if (
            options.hangTable === table ||
            (options.hangData && table !== 'admin_roles')
          ) {
            return new Promise(() => {});
          }

          if (table === 'admin_roles') {
            return {
              data: clone(
                Object.hasOwn(options, 'role')
                  ? options.role
                  : ROLE
              ),
              error: options.roleError || null,
            };
          }

          return {
            data:
              table === 'clr_program_configuration' && single
                ? clone(
                    Object.hasOwn(options, 'config')
                      ? options.config
                      : CONFIG
                  )
                : null,
            error: options.tableError || null,
          };
        },
      };

      return query;
    },
  };
}

async function invoke(options = {}) {
  const client = options.client || fakeClient();

  const provider = {
    initializations: 0,
    prices: [],
  };

  const defaultStripe = async key => {
    provider.initializations++;

    assert.equal(key, PRICE_ENV.STRIPE_SECRET_KEY);

    return {
      prices: {
        retrieve: async id => {
          provider.prices.push(id);
          return clone(PRICES[id]);
        },
      },
    };
  };

  const handler = createFinancialTesterHandler({
    env: {
      CARDLEO_FINANCIAL_TESTER_ENABLED: 'true',
      ...options.env,
    },
    getClient: options.getClient || (async () => client),
    getStripe: options.getStripe || defaultStripe,
    rateLimit:
      options.rateLimit ||
      (() => ({ allowed: true })),
    now: () => Date.UTC(2026, 10, 27, 12),
    timeoutMs: options.timeoutMs ?? 200,
  });

  const res = response();

  await handler({
    method: options.method || 'GET',
    headers:
      options.headers ??
      { authorization: 'Bearer valid-test-token' },
    query: options.query || {},
    ...(options.rawHeaders
      ? { rawHeaders: options.rawHeaders }
      : {}),
  }, res);

  return { res, client, provider };
}

function assertNoProof(body) {
  for (const flag of FLAGS) {
    assert.equal(body[flag], false, flag);
  }
}

function configurationCheck(res, id) {
  return res.body.configuration.checks.find(
    c => c.id === id
  );
}

// Authorization and request boundaries.

test('disabled and noncanonical feature flags never initialize privileged services', async () => {
  for (const flag of [
    'false', 'TRUE', '1', '', undefined, true,
  ]) {
    let initialized = 0;

    const { res } = await invoke({
      env: {
        CARDLEO_FINANCIAL_TESTER_ENABLED: flag,
      },
      getClient: async () => {
        initialized++;
        throw Error('PRIVATE_INIT');
      },
    });

    assert.equal(res.statusCode, 404);
    assert.equal(initialized, 0);
    assertNoProof(res.body);
  }
});

test('every non-GET method is rejected before authentication or data access', async () => {
  for (const method of [
    'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD',
  ]) {
    const { res, client } = await invoke({ method });

    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.Allow, 'GET');
    assert.deepEqual(client.calls, []);
  }
});

test('missing bearer, member cookies and malformed authorization cannot grant admin access', async () => {
  for (const headers of [
    {},
    { cookie: 'cardleo_session=forged-admin' },
    { authorization: ['Bearer x'] },
    { authorization: 'Bearer x extra' },
    { authorization: 'Bearer a,b' },
    { authorization: 'Bearer ' },
    {
      authorization: 'Bearer x',
      Authorization: 'Bearer y',
    },
  ]) {
    const { res, client } = await invoke({ headers });

    assert.equal(res.statusCode, 401);
    assert.deepEqual(client.calls, []);
    assert.equal(
      res.headers['WWW-Authenticate'],
      'Bearer'
    );
  }
});

test('duplicate raw Authorization headers fail before Supabase verification', async () => {
  const { res, client } = await invoke({
    rawHeaders: [
      'Authorization', 'Bearer x',
      'authorization', 'Bearer y',
    ],
  });

  assert.equal(res.statusCode, 401);
  assert.deepEqual(client.calls, []);
});

test('invalid tokens and Auth service failures remain separate safe errors', async () => {
  for (const [authError, status] of [
    [{ status: 401, message: 'PRIVATE_AUTH' }, 401],
    [{ status: 503, message: 'PRIVATE_AUTH' }, 503],
  ]) {
    const { res, client } = await invoke({
      client: fakeClient({ authError }),
    });

    assert.equal(res.statusCode, status);
    assert.equal(client.calls.length, 1);
    assert.ok(
      !JSON.stringify(res.body).includes('PRIVATE_AUTH')
    );
  }
});

test('financial tester requires both rewards-management and audit-log permissions', async () => {
  for (const role of [
    null,
    {
      profile_id: USER.id,
      can_manage_rewards: true,
    },
    {
      profile_id: USER.id,
      can_view_audit_logs: true,
    },
    {
      profile_id: USER.id,
      is_super_admin: 'true',
    },
  ]) {
    const { res, client } = await invoke({
      client: fakeClient({ role }),
    });

    assert.equal(res.statusCode, 403);

    assert.deepEqual(
      client.calls
        .filter(c => c[0] === 'from')
        .map(c => c[1]),
      ['admin_roles']
    );
  }
});

test('unverified, anonymous, deleted and banned accounts cannot use diagnostics', async () => {
  for (const patch of [
    { email_confirmed_at: null },
    { is_anonymous: true },
    { deleted_at: '2026-01-01' },
    { banned_until: '2099-01-01T00:00:00.000Z' },
  ]) {
    const { res } = await invoke({
      client: fakeClient({
        authUser: { ...USER, ...patch },
      }),
    });

    assert.equal(res.statusCode, 403);
  }
});

test('user-editable metadata cannot grant permissions and mismatched role ownership is rejected', async () => {
  const forged = await invoke({
    client: fakeClient({
      authUser: {
        ...USER,
        user_metadata: {
          is_super_admin: true,
          can_manage_rewards: true,
        },
      },
      role: null,
    }),
  });

  assert.equal(forged.res.statusCode, 403);

  const mismatch = await invoke({
    client: fakeClient({
      role: {
        ...ROLE,
        profile_id: 'another-user',
      },
    }),
  });

  assert.equal(mismatch.res.statusCode, 403);
});

test('role lookup errors fail closed without treating an error as a missing role', async () => {
  const { res } = await invoke({
    env: { ADMIN_EMAILS: USER.email },
    client: fakeClient({
      roleError: { message: 'PRIVATE_ROLE' },
    }),
  });

  assert.equal(res.statusCode, 503);
  assert.ok(
    !JSON.stringify(res.body).includes('PRIVATE_ROLE')
  );
});

test('verified admin email fallback works only for a verified missing role', async () => {
  const env = { ADMIN_EMAILS: USER.email };

  assert.equal(
    (await invoke({
      env,
      client: fakeClient({ role: null }),
    })).res.statusCode,
    200
  );

  assert.equal(
    (await invoke({
      env,
      client: fakeClient({
        role: null,
        authUser: {
          ...USER,
          email_confirmed_at: null,
        },
      }),
    })).res.statusCode,
    403
  );

  assert.equal(
    (await invoke({
      env,
      client: fakeClient({
        role: {
          profile_id: USER.id,
          can_manage_rewards: false,
          can_view_audit_logs: false,
        },
      }),
    })).res.statusCode,
    403
  );
});

test('a verified database super-admin can read diagnostics', async () => {
  const { res } = await invoke({
    client: fakeClient({
      role: {
        profile_id: USER.id,
        is_super_admin: true,
      },
    }),
  });

  assert.equal(res.statusCode, 200);
  assertNoProof(res.body);
});

test('rate limiting stops all authentication and diagnostic work', async () => {
  const { res, client, provider } = await invoke({
    rateLimit: () => ({ allowed: false }),
  });

  assert.equal(res.statusCode, 429);
  assert.deepEqual(client.calls, []);
  assert.equal(provider.initializations, 0);
});

test('unknown query filters are rejected after auth without reading financial tables', async () => {
  const { res, client } = await invoke({
    query: { memberId: USER.id },
  });

  assert.equal(res.statusCode, 400);

  assert.deepEqual(
    client.calls
      .filter(c => c[0] === 'from')
      .map(c => c[1]),
    ['admin_roles']
  );
});

test('all responses prohibit shared caching', async () => {
  for (const options of [
    {},
    { method: 'POST' },
    { headers: {} },
  ]) {
    const { res } = await invoke(options);

    assert.equal(
      res.headers['Cache-Control'],
      'private, no-store'
    );
    assert.equal(
      res.headers['CDN-Cache-Control'],
      'no-store'
    );
    assert.equal(
      res.headers['Vercel-CDN-Cache-Control'],
      'no-store'
    );
    assert.equal(res.headers.Vary, 'Authorization');
    assert.equal(
      res.headers['X-Robots-Tag'],
      'noindex, nofollow'
    );
  }
});

// Diagnostic reads and configuration reporting.

test('successful diagnostics read CLR tables without RPCs, row writes or provider transactions', async () => {
  const { res, client, provider } = await invoke();

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.readOnly, true);
  assert.equal(res.body.authenticated, true);

  assert.deepEqual(
    res.body.database.map(c => c.id),
    TABLES.map(t => `db-${t}`)
  );

  assert.ok(res.body.database.every(
    c => c.status === 'PASS' &&
      c.scope === 'connectivity_only'
  ));

  assert.deepEqual(client.writes, []);
  assert.equal(provider.initializations, 0);
  assert.equal(res.body.modelEvidenceSaved, false);
  assert.equal(res.body.endToEnd.status, 'NOT_RUN');
  assertNoProof(res.body);
});

test('report carries deterministic time, counts and no false overall readiness', async () => {
  const { res } = await invoke();

  assert.equal(
    res.body.generatedAt,
    '2026-11-27T12:00:00.000Z'
  );

  const all = [
    ...res.body.sourceReview.checks,
    ...res.body.scenarios.checks,
    ...res.body.database,
    ...res.body.configuration.checks,
    ...res.body.stripeChecks,
  ];

  for (const [status, count] of Object.entries(res.body.summary)) {
    assert.equal(
      count,
      all.filter(c => c.status === status).length
    );
  }

  assert.ok(
    ['REVIEW_REQUIRED', 'INCOMPLETE'].includes(
      res.body.overallStatus
    )
  );

  assertNoProof(res.body);
});

test('missing or malformed singleton configuration reports unknown flags instead of healthy defaults', async () => {
  for (const config of [
    null,
    {
      ...CONFIG,
      financial_processing_enabled: 'true',
    },
    {
      ...CONFIG,
      expected_stripe_livemode: undefined,
    },
    {
      ...CONFIG,
      id: 2,
    },
  ]) {
    const { res } = await invoke({
      client: fakeClient({ config }),
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.configuration.available, false);
    assert.equal(
      res.body.configuration.financialProcessingEnabled,
      null
    );
    assert.equal(
      res.body.configuration.payoutsEnabled,
      null
    );
  }
});

test('nonempty policy configuration is reported as presence rather than owner approval', async () => {
  const { res } = await invoke({
    client: fakeClient({
      config: {
        ...CONFIG,
        cross_state_pool_allocation: {
          privateValue: 'PRIVATE_POLICY',
        },
        approved_at: '2026-11-22',
      },
    }),
  });

  assert.equal(
    configurationCheck(res, 'policy-approval').status,
    'NOT_VERIFIED'
  );
  assert.equal(
    configurationCheck(
      res,
      'config-cross_state_pool_allocation'
    ).status,
    'PASS'
  );
  assert.ok(
    !JSON.stringify(res.body).includes('PRIVATE_POLICY')
  );
});

test('unresolved policies, invalid anchor and invalid timezone remain blocked', async () => {
  const { res } = await invoke({
    client: fakeClient({
      config: {
        ...CONFIG,
        hold_start_policy: null,
        first_pool_period_start: '2026-02-30',
        payout_timezone: 'invalid-timezone',
      },
    }),
  });

  for (const id of [
    'config-hold_start_policy',
    'pool-anchor',
    'payout-timezone',
  ]) {
    assert.equal(
      configurationCheck(res, id).status,
      'BLOCKED'
    );
  }
});

test('database mode, rules version and quarterly interval mismatches remain visible', async () => {
  const { res } = await invoke({
    client: fakeClient({
      config: {
        ...CONFIG,
        expected_stripe_livemode: true,
        rules_version: 'obsolete',
        pool_payout_interval_months: 4,
      },
    }),
  });

  for (const id of [
    'expected-mode',
    'rules-version',
    'pool-interval',
  ]) {
    assert.equal(
      configurationCheck(res, id).status,
      'BLOCKED'
    );
  }
});

test('enabled database flags are reported without enabling transactions or implying launch approval', async () => {
  const { res, client } = await invoke({
    client: fakeClient({
      config: {
        ...CONFIG,
        financial_processing_enabled: true,
        payouts_enabled: true,
      },
    }),
  });

  assert.equal(
    res.body.configuration.financialProcessingEnabled,
    true
  );
  assert.equal(
    res.body.configuration.payoutsEnabled,
    true
  );
  assert.equal(
    res.body.configuration.settingsChanged,
    false
  );
  assert.deepEqual(client.writes, []);
  assertNoProof(res.body);
});

test('database errors preserve failed checks and redact internal error details', async () => {
  const { res } = await invoke({
    client: fakeClient({
      tableError: { message: 'PRIVATE_DB_DETAILS' },
    }),
  });

  assert.equal(res.statusCode, 200);
  assert.ok(
    res.body.database.every(c => c.status === 'FAIL')
  );
  assert.equal(res.body.configuration.available, false);
  assert.ok(
    !JSON.stringify(res.body).includes('PRIVATE_DB_DETAILS')
  );
});

test('client initialization errors and authentication timeouts return safe unavailable responses', async () => {
  const failed = await invoke({
    getClient: async () => {
      throw Error('PRIVATE_INIT');
    },
  });

  assert.equal(failed.res.statusCode, 503);
  assert.ok(
    !JSON.stringify(failed.res.body).includes('PRIVATE_INIT')
  );

  const timedOut = await invoke({
    client: fakeClient({ hangAuth: true }),
    timeoutMs: 5,
  });

  assert.equal(timedOut.res.statusCode, 503);
});

test('diagnostic database timeouts fail individual checks without hanging the report', async () => {
  const { res } = await invoke({
    client: fakeClient({ hangData: true }),
    timeoutMs: 5,
  });

  assert.equal(res.statusCode, 200);
  assert.ok(
    res.body.database.every(c => c.status === 'FAIL')
  );
  assert.equal(res.body.configuration.available, false);
});

// Stripe reads are test-only and validate all three price identities.

test('live, missing and malformed Stripe keys never initialize a provider client', async () => {
  for (const key of [
    'sk_live_DO_NOT_USE',
    'rk_live_DO_NOT_USE',
    '',
    undefined,
    'invalid',
  ]) {
    let calls = 0;

    const { res } = await invoke({
      env: { STRIPE_SECRET_KEY: key },
      getStripe: async () => {
        calls++;
        throw Error('NO_PROVIDER');
      },
    });

    assert.equal(calls, 0);
    assert.equal(
      res.body.stripeChecks[0].status,
      'NOT_RUN'
    );
    assert.ok(
      !JSON.stringify(res.body).includes('DO_NOT_USE')
    );
    assertNoProof(res.body);
  }
});

test('three test prices validate $25 once, $20 monthly and $1,000 once', async () => {
  const { res, provider } = await invoke({
    env: PRICE_ENV,
  });

  assert.deepEqual(
    res.body.stripeChecks.map(c => c.status),
    ['PASS', 'PASS', 'PASS']
  );
  assert.deepEqual(
    provider.prices.sort(),
    ['price_activation', 'price_founder', 'price_monthly']
  );
  assert.equal(provider.initializations, 1);
  assertNoProof(res.body);
});

test('wrong monthly amount, currency, mode, active status and recurrence fail validation', async () => {
  for (const patch of [
    { unit_amount: 1999 },
    { currency: 'cad' },
    { livemode: true },
    { active: false },
    { id: 'price_wrong' },
    { billing_scheme: 'tiered' },
    { type: 'one_time' },
    {
      recurring: {
        interval: 'year',
        interval_count: 1,
      },
    },
    {
      recurring: {
        interval: 'month',
        interval_count: 2,
      },
    },
  ]) {
    const { res } = await invoke({
      env: PRICE_ENV,
      getStripe: async () => ({
        prices: {
          retrieve: async id => ({
            ...clone(PRICES[id]),
            ...(id === 'price_monthly' ? patch : {}),
          }),
        },
      }),
    });

    assert.equal(
      res.body.stripeChecks.find(
        c => c.id === 'monthly'
      ).status,
      'FAIL'
    );
  }
});

test('founder price cannot be recurring, discounted, live or a different identity', async () => {
  for (const patch of [
    { unit_amount: 10000 },
    {
      type: 'recurring',
      recurring: {
        interval: 'month',
        interval_count: 1,
      },
    },
    { id: 'price_wrong' },
    { livemode: true },
    { currency: 'eur' },
  ]) {
    const { res } = await invoke({
      env: PRICE_ENV,
      getStripe: async () => ({
        prices: {
          retrieve: async id => ({
            ...clone(PRICES[id]),
            ...(id === 'price_founder' ? patch : {}),
          }),
        },
      }),
    });

    assert.equal(
      res.body.stripeChecks.find(
        c => c.id === 'founder'
      ).status,
      'FAIL'
    );
  }
});

test('missing and malformed price IDs do not cause provider initialization', async () => {
  let calls = 0;

  const { res } = await invoke({
    env: {
      STRIPE_SECRET_KEY: PRICE_ENV.STRIPE_SECRET_KEY,
      CARDLEO_FOUNDER_PRICE_ID: 'PRIVATE/bad-price',
    },
    getStripe: async () => {
      calls++;
      throw Error('NO_PROVIDER');
    },
  });

  assert.equal(calls, 0);
  assert.ok(
    res.body.stripeChecks.every(c => c.status === 'FAIL')
  );
  assert.ok(
    !JSON.stringify(res.body).includes('PRIVATE/bad-price')
  );
});

test('provider exceptions and initialization or price timeouts stay redacted', async () => {
  for (const getStripe of [
    async () => {
      throw Error('PRIVATE_PROVIDER');
    },
    () => new Promise(() => {}),
    async () => ({
      prices: {
        retrieve: () => new Promise(() => {}),
      },
    }),
  ]) {
    const { res } = await invoke({
      env: PRICE_ENV,
      getStripe,
      timeoutMs: 5,
    });

    assert.equal(res.statusCode, 200);
    assert.ok(
      res.body.stripeChecks.every(c => c.status === 'FAIL')
    );
    assert.ok(
      !JSON.stringify(res.body).includes('PRIVATE_PROVIDER')
    );
  }
});

// Local arithmetic, model assumptions and bundled static evidence.

test('File 61 executes 13 arithmetic and 86 model checks without integration approval', () => {
  const report = runFinancialScenarios();

  assert.equal(
    report.scope,
    'arithmetic_and_isolated_financial_model'
  );
  assert.equal(report.status, 'PASS');

  assert.deepEqual(report.summary, {
    total: 99,
    passed: 99,
    failed: 0,
    arithmetic: 13,
    model: 86,
  });

  assertNoProof(report);
  assert.equal(report.livePolicyApproved, false);
});

test('diagnostic examples retain repeating bonuses and quarterly pool arithmetic', () => {
  const checks = runFinancialScenarios().checks;

  for (const [id, expected] of [
    ['monthly-total', 2000],
    ['bonus-twenty', 20000],
    ['bonus-thirty', 30000],
    ['pool-three-month-example', 1200000],
    ['pool-three-month-100', 12000],
  ]) {
    assert.equal(
      checks.find(c => c.id === id).actual,
      expected
    );
  }
});

test('confirmed owner rules retain lifetime membership, recruiting, quarterly pool and team preservation', () => {
  assert.match(
    CONFIRMED_OWNER_RULES.founderMembership,
    /replaces the \$25 enrollment and \$20 monthly/
  );
  assert.match(
    CONFIRMED_OWNER_RULES.founderRecruiting,
    /without paying a monthly fee themselves/
  );
  assert.match(
    CONFIRMED_OWNER_RULES.founderDistributions,
    /three months/
  );
  assert.match(
    CONFIRMED_OWNER_RULES.payoutGates,
    /30-day.*four-recruit/
  );
  assert.match(
    CONFIRMED_OWNER_RULES.delinquency,
    /relationships are retained/
  );
  assert.match(
    CONFIRMED_OWNER_RULES.reactivation,
    /two missed months require \$40/
  );

  assert.equal(FINANCIAL_REQUIREMENTS.poolCount, 1);
  assert.equal(
    FINANCIAL_REQUIREMENTS.poolPayoutIntervalMonths,
    3
  );
  assert.equal(FINANCIAL_REQUIREMENTS.foundersPerState, 100);
});

test('authenticated report separates confirmed rules, pending decisions and model assumptions', async () => {
  const { res } = await invoke();

  assert.deepEqual(
    res.body.confirmedOwnerRules,
    CONFIRMED_OWNER_RULES
  );
  assert.deepEqual(
    res.body.ownerDecisions,
    OWNER_DECISIONS
  );

  assert.ok(
    res.body.ownerDecisions.some(
      d => d.id === 'pool-state-allocation'
    )
  );
  assert.ok(
    res.body.ownerDecisions.some(
      d => d.id === 'bonus-qualification'
    )
  );
  assert.equal(
    res.body.scenarios.policyAssumptions.poolSplit,
    'equal_all_eligible_founders'
  );
  assert.equal(
    res.body.scenarios.livePolicyApproved,
    false
  );
});

test('bundled source snapshot fingerprint is internally consistent without claiming filesystem freshness', () => {
  assert.equal(sourceReview.auditVersion, 2);
  assert.equal(
    sourceReview.scope,
    'source_review_snapshot'
  );

  const expected = createHash('sha256')
    .update(JSON.stringify({
      auditVersion: sourceReview.auditVersion,
      inventory: sourceReview.inventory,
    }))
    .digest('hex');

  assert.equal(sourceReview.sourceFingerprint, expected);
  assert.equal(sourceReview.ready, false);
  assert.equal(sourceReview.testsExecuted, false);
  assert.equal(sourceReview.productionVerified, false);

  assert.ok(sourceReview.checks.every(
    c => ['BLOCKED', 'NOT_VERIFIED'].includes(c.status)
  ));
});

test('endpoint labels bundled snapshot freshness unverified after any local edits', async () => {
  const { res } = await invoke();

  assert.equal(
    res.body.sourceReview.freshness,
    'NOT_VERIFIED'
  );
  assert.equal(
    res.body.sourceReview.sourceFingerprint,
    sourceReview.sourceFingerprint
  );
  assert.match(
    res.body.sourceReview.freshnessNote,
    /File 62 --write/
  );

  assertNoProof(res.body);
});

test('returned JSON excludes tokens, privileged keys, role rows and provider objects', async () => {
  const { res, client } = await invoke({
    env: PRICE_ENV,
  });

  const output = JSON.stringify(res.body);

  for (const secret of [
    'valid-test-token',
    PRICE_ENV.STRIPE_SECRET_KEY,
    USER.id,
    USER.email,
  ]) {
    assert.ok(!output.includes(secret));
  }

  assert.deepEqual(client.writes, []);
});