/**
 * File 64 — api/admin/financial-tester.js
 * GET-only admin diagnostics. Requires CARDLEO_FINANCIAL_TESTER_ENABLED=true.
 * Shared File 4 authentication: rewards management AND audit permission.
 * Reads schema connectivity, one configuration row and TEST Stripe prices.
 * Runs File 61's pure local scenarios; never charges, writes or sends email.
 * File 60 separately saves explicitly requested model-run evidence.
 */
import sourceReview from '../../lib/financial-source-review.js';
import {
  runFinancialScenarios, OWNER_DECISIONS, CONFIRMED_OWNER_RULES,
} from '../../lib/financial-test-scenarios.js';
import {
  createAdminAuth, AdminAuthError, ADMIN_PERMISSION_GROUPS,
} from '../../lib/admin-auth.js';
import { PROGRAM_RULES } from '../../lib/program-rules.js';
import { adminRateLimit } from '../../lib/rate-limit.js';

const TABLES = Object.freeze([
  'signups', 'clr_program_configuration', 'clr_founder_seats',
  'clr_founder_reservations', 'clr_founder_memberships', 'clr_referral_links',
  'clr_payments', 'clr_monthly_allocations', 'clr_recruit_qualifications',
  'clr_reward_awards', 'clr_pool_periods', 'clr_pool_state_distributions',
  'clr_financial_adjustments', 'clr_payout_batches', 'clr_payout_items',
  'clr_payout_attempts', 'clr_financial_test_runs',
]);
const CONFIG_COLUMNS = [
  'id', 'rules_version', 'financial_processing_enabled', 'payouts_enabled',
  'expected_stripe_livemode', 'pool_payout_interval_months',
  'first_pool_period_start', 'payout_timezone', 'cross_state_pool_allocation',
  'recruit_qualification_policy', 'missing_sponsor_allocation_policy',
  'hold_start_policy', 'approved_at',
].join(',');
const REQUIRED = ADMIN_PERMISSION_GROUPS.FINANCIAL_TESTING;
const PRICE_ID = /^price_[A-Za-z0-9]{1,128}$/;
const TEST_KEY = /^(sk|rk)_test_[A-Za-z0-9_]{4,}$/;
const proof = () => ({
  readyForProduction: false, productionVerified: false,
  providerVerified: false, databaseVerified: false,
  stripeSandboxExecuted: false, realPaymentsExecuted: false,
});
const rowCheck = (id, title, status, scope, evidence, action) => ({
  id, title, status, scope, evidence, ...(action ? { action } : {}),
});
const configuredObject = value => !!value && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).length > 0;

export function createFinancialTesterHandler({
  env = process.env,
  getClient = async () => (await import('../../lib/supabase-admin.js')).supabaseAdmin,
  getStripe = async key => {
    const { default: Stripe } = await import('stripe');
    return new Stripe(key, { timeout: 5000, maxNetworkRetries: 0 });
  },
  authenticate = null,
  rateLimit = adminRateLimit,
  timeoutMs = 5000,
  now = () => Date.now(),
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    throw new TypeError('timeoutMs must be an integer between 1 and 10000.');
  }
  // Use the shared authorization implementation even when clients are injected
  // for local tests. Do not recreate email/role rules in this endpoint.
  const authorize = authenticate || createAdminAuth({
    env, getClient, timeoutMs,
  }).authenticateAdmin;

  async function bounded(operation) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve(operation),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('DIAGNOSTIC_TIMEOUT')), timeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }
  async function read(query) {
    const result = await bounded(query.abortSignal(AbortSignal.timeout(timeoutMs)));
    if (!result || result.error) throw new Error('DIAGNOSTIC_READ_FAILED');
    return result.data;
  }
  async function tableChecks(client) {
    return Promise.all(TABLES.map(async table => {
      try {
        await read(client.from(table).select('*', { head: true }).limit(0));
        return rowCheck(`db-${table}`, `${table} readable`, 'PASS', 'connectivity_only',
          'Read-only access succeeded. Column completeness, RLS enforcement, constraints, contents and financial accuracy were not verified.');
      } catch {
        return rowCheck(`db-${table}`, `${table} readable`, 'FAIL', 'connectivity_only',
          'Table access failed or timed out. No database error details are returned.',
          'Check migrations, service configuration and database availability.');
      }
    }));
  }
  async function configurationChecks(client) {
    let row;
    try {
      row = await read(client.from('clr_program_configuration').select(CONFIG_COLUMNS)
        .eq('id', 1).maybeSingle());
      if (row?.id !== 1 || typeof row.financial_processing_enabled !== 'boolean' ||
        typeof row.payouts_enabled !== 'boolean' ||
        ![null, true, false].includes(row.expected_stripe_livemode)) throw new Error('INVALID_CONFIG');
    } catch {
      return { available: false, financialProcessingEnabled: null, payoutsEnabled: null,
        expectedStripeLivemode: null, checks: [rowCheck('configuration', 'Financial configuration',
          'FAIL', 'configuration_only', 'The singleton configuration could not be verified. No settings were changed.')] };
    }
    const checks = [];
    const check = (id, title, valid, yes, no) => checks.push(rowCheck(id, title,
      valid ? 'PASS' : 'BLOCKED', 'configuration_only', valid ? yes : no));
    check('rules-version', 'Database rules version matches File 1', row.rules_version === PROGRAM_RULES.version,
      'Stored rules version matches the bundled rules. This does not verify procedure behavior.',
      'Stored rules version differs from the bundled rules or is missing. Review migrations.');
    check('pool-interval', 'Stored pool interval is three months', row.pool_payout_interval_months === 3,
      'Stored interval is three months; no period was closed.', 'The stored pool interval is not three months.');
    check('expected-mode', 'Database expects Stripe test mode', row.expected_stripe_livemode === false,
      'Stored expected mode is test. No checkout or webhook was executed.',
      'Expected Stripe mode is unset or live. This tester will not use live Stripe keys.');
    const policyFields = [
      ['cross_state_pool_allocation', 'Cross-state pool policy recorded'],
      ['recruit_qualification_policy', 'Recruit qualification policy recorded'],
      ['missing_sponsor_allocation_policy', 'Missing-sponsor policy recorded'],
      ['hold_start_policy', 'Hold-start policy recorded'],
    ];
    for (const [field, title] of policyFields) {
      check(`config-${field}`, title, configuredObject(row[field]),
        'A nonempty configuration object exists. Its correctness and owner approval are not verified.',
        'A required policy object is missing or empty. Test assumptions do not supply live policy.');
    }
    const date = row.first_pool_period_start;
    const validDate = typeof date === 'string' && /^20\d{2}-\d{2}-01$/.test(date) &&
      Number.isFinite(Date.parse(`${date}T00:00:00.000Z`)) &&
      new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) === date;
    check('pool-anchor', 'Pool start month recorded', validDate,
      'A valid first-of-month date is stored. Owner approval and scheduling are not verified.',
      'A valid first-of-month pool start date is required.');
    let validTimezone = false;
    try {
      if (typeof row.payout_timezone === 'string' && row.payout_timezone.length <= 100) {
        new Intl.DateTimeFormat('en-US', { timeZone: row.payout_timezone }).format(0);
        validTimezone = true;
      }
    } catch { /* Unknown timezone stays blocked. */ }
    check('payout-timezone', 'Payout timezone recorded', validTimezone,
      'The stored timezone is recognized by this runtime; database timezone behavior is not verified.',
      'A recognized payout timezone must be configured.');
    checks.push(rowCheck('policy-approval', 'Live policy approval', 'NOT_VERIFIED', 'configuration_only',
      'Configuration presence and timestamps cannot prove owner approval. Review the decisions and deployed procedures separately.'));
    return { available: true, financialProcessingEnabled: row.financial_processing_enabled,
      payoutsEnabled: row.payouts_enabled, expectedStripeLivemode: row.expected_stripe_livemode,
      settingsChanged: false, checks };
  }
  async function priceChecks() {
    const key = typeof env.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY : '';
    if (!TEST_KEY.test(key)) return [rowCheck('stripe-sandbox', 'Stripe sandbox prices',
      'NOT_RUN', 'sandbox_configuration',
      'A test-mode Stripe key is required. Live keys are never used by this tester.')];
    const specs = [
      ['enrollment', env.CARDLEO_ACTIVATION_PRICE_ID, PROGRAM_RULES.regular.enrollmentCents, false],
      ['monthly', env.CARDLEO_MONTHLY_PRICE_ID, PROGRAM_RULES.regular.monthlyCents, true],
      ['founder', env.CARDLEO_FOUNDER_PRICE_ID, PROGRAM_RULES.founder.purchaseCents, false],
    ];
    // Initialize the provider only when at least one well-formed price can be read.
    let stripe;
    if (specs.some(([, id]) => typeof id === 'string' && PRICE_ID.test(id))) {
      try { stripe = await bounded(getStripe(key)); } catch { stripe = null; }
    }
    return Promise.all(specs.map(async ([id, priceId, cents, recurring]) => {
      const title = `${id} price`;
      if (typeof priceId !== 'string' || !PRICE_ID.test(priceId)) {
        return rowCheck(id, title, 'FAIL', 'sandbox_configuration', 'A valid Stripe price ID is not configured.');
      }
      try {
        const price = await bounded(stripe.prices.retrieve(priceId));
        const matches = price.id === priceId && price.livemode === false && price.active === true &&
          price.currency === 'usd' && price.unit_amount === cents && price.billing_scheme === 'per_unit' &&
          price.type === (recurring ? 'recurring' : 'one_time') &&
          (recurring ? price.recurring?.interval === 'month' && price.recurring?.interval_count === 1
            : price.recurring === null);
        return rowCheck(id, title, matches ? 'PASS' : 'FAIL', 'sandbox_configuration', matches
          ? 'Retrieved test price matches amount, USD, active status and recurrence. No charge was made.'
          : 'Retrieved price does not match the required identity, test mode, amount, USD, active status or recurrence.');
      } catch {
        return rowCheck(id, title, 'FAIL', 'sandbox_configuration',
          'Test price lookup failed or timed out. Check account, key and price configuration.');
      }
    }));
  }

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const send = (status, body) => res.status(status).json({ ...body, ...proof() });
    if (env.CARDLEO_FINANCIAL_TESTER_ENABLED !== 'true') {
      return send(404, { ok: false, success: false, code: 'NOT_FOUND' });
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(405, { ok: false, success: false, code: 'METHOD_NOT_ALLOWED' });
    }
    try {
      if (rateLimit(req, res)?.allowed === false) {
        return send(429, { ok: false, success: false, code: 'ADMIN_RATE_LIMITED' });
      }
      const admin = await bounded(authorize(req, { requiredPermissions: REQUIRED }));
      if (!admin?.id || (admin.isSuperAdmin !== true &&
        !REQUIRED.every(permission => admin.permissions?.[permission] === true))) {
        return send(403, { ok: false, success: false, code: 'ADMIN_PERMISSION_REQUIRED' });
      }
      if (req.query && Object.keys(req.query).length) {
        return send(400, { ok: false, success: false, code: 'INVALID_DIAGNOSTIC_QUERY' });
      }
      const client = await bounded(getClient());
      const [database, configuration, stripeChecks] = await Promise.all([
        tableChecks(client), configurationChecks(client), priceChecks(),
      ]);
      const scenarios = runFinancialScenarios();
      const checks = [...sourceReview.checks, ...scenarios.checks, ...database,
        ...configuration.checks, ...stripeChecks];
      const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0, NOT_VERIFIED: 0 };
      for (const check of checks) {
        if (Object.hasOwn(counts, check.status)) counts[check.status]++;
      }
      return send(200, {
        ok: true, success: true, authenticated: true, readOnly: true,
        generatedAt: new Date(now()).toISOString(),
        overallStatus: counts.FAIL || counts.BLOCKED ? 'REVIEW_REQUIRED' : 'INCOMPLETE',
        sourceReview: { ...sourceReview, freshness: 'NOT_VERIFIED',
          freshnessNote: 'Bundled File 63 snapshot. Run File 62 --write after changes; runtime source bytes and deployment freshness are not checked here.' },
        scenarios, database, configuration, stripeChecks, summary: counts,
        confirmedOwnerRules: CONFIRMED_OWNER_RULES, ownerDecisions: OWNER_DECISIONS,
        modelRunEndpoint: '/api/admin/financial-test-runs',
        modelEvidenceSaved: false,
        endToEnd: { status: 'NOT_RUN', scope: 'integration',
          evidence: 'No checkout, signed webhook delivery, ledger write, concurrent founder reservation, refund, Access sync, card load or payout was performed.' },
        note: 'PASS applies only to each labeled check. Database connectivity, test price reads and model results do not establish financial integration or production readiness.',
      });
    } catch (error) {
      if (error instanceof AdminAuthError) {
        const status = [401, 403, 429].includes(error.status) ? error.status : 503;
        if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        const code = status === 401 ? 'ADMIN_LOGIN_REQUIRED' : status === 403
          ? 'ADMIN_PERMISSION_REQUIRED' : status === 429 ? 'ADMIN_RATE_LIMITED' : 'ADMIN_AUTH_UNAVAILABLE';
        return send(status, { ok: false, success: false, code });
      }
      return send(503, { ok: false, success: false, code: 'DIAGNOSTICS_UNAVAILABLE' });
    }
  };
}

export default createFinancialTesterHandler();