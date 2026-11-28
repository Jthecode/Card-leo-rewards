/**
 * File 66 — admin/financial-tester.js
 * Controller for File 65. Manual GET diagnostics only; no payments or writes.
 * Requires File 64's response contract. Does not call File 60 or save evidence.
 */
(() => {
  'use strict';
  const OWNER = 'CardLeoFinancialTester';
  const REQUIRED = [
    'run', 'login', 'message', 'results', 'checked-at', 'report-status',
    'report-note', 'model-pass-count', 'model-fail-count', 'configuration-state',
    'configuration', 'integration', 'model-policy', 'model-limitations',
    'scenarios', 'snapshot', 'source', 'confirmed', 'decisions',
  ];
  const ENDPOINT = '/api/admin/financial-tester';
  const TIMEOUT_MS = 45000;
  const MAX_RESPONSE = 2 * 1024 * 1024;
  const FLAGS = ['readyForProduction', 'productionVerified', 'providerVerified',
    'databaseVerified', 'stripeSandboxExecuted', 'realPaymentsExecuted'];
  const STATUSES = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN', 'NOT_VERIFIED'];
  const SCOPES = {
    source_review: 'Source text only', arithmetic_only: 'Arithmetic',
    isolated_financial_model: 'In-memory model', connectivity_only: 'Table access only',
    configuration_only: 'Stored configuration', sandbox_configuration: 'Test price configuration',
    integration: 'Integration not executed',
  };
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const text = (value, max = 6000) => typeof value === 'string' && value.length > 0 && value.length <= max;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const scalar = value => value === null || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value)) || text(value, 1000);

  function requireValue(valid) {
    if (!valid) throw new Error('INVALID_REPORT');
  }

  function checks(rows, scopes, statuses = STATUSES, maximum = 500) {
    requireValue(Array.isArray(rows) && rows.length > 0 && rows.length <= maximum);
    const ids = new Set();

    for (const row of rows) {
      requireValue(isObject(row) && text(row.id, 150) && !ids.has(row.id) &&
        text(row.title, 1000) && statuses.includes(row.status) && scopes.includes(row.scope));
      ids.add(row.id);
      requireValue(row.evidence === undefined || text(row.evidence));
      requireValue(row.action === undefined || text(row.action));

      if (scopes.includes('arithmetic_only')) {
        requireValue(scalar(row.actual) && scalar(row.expected));
        requireValue(row.status === (Object.is(row.actual, row.expected) ? 'PASS' : 'FAIL'));
      } else {
        requireValue(text(row.evidence));
      }
    }
  }

  function validate(report) {
    requireValue(isObject(report) && report.ok === true && report.success === true &&
      report.authenticated === true && report.readOnly === true && report.modelEvidenceSaved === false);
    requireValue(FLAGS.every(flag => report[flag] === false));
    requireValue(text(report.generatedAt, 40) && Number.isFinite(Date.parse(report.generatedAt)) &&
      new Date(report.generatedAt).toISOString() === report.generatedAt);
    requireValue(text(report.note));

    const source = report.sourceReview;
    const model = report.scenarios;
    const config = report.configuration;

    requireValue(isObject(source) && source.scope === 'source_review_snapshot' && source.auditVersion === 2 &&
      source.ready === false && source.productionVerified === false && source.providerVerified === false &&
      source.databaseVerified === false && source.testsExecuted === false && source.realPaymentsExecuted === false &&
      source.freshness === 'NOT_VERIFIED' && /^[a-f0-9]{64}$/.test(source.sourceFingerprint));
    checks(source.checks, ['source_review'], ['BLOCKED', 'NOT_VERIFIED'], 100);

    requireValue(isObject(model) && model.scope === 'arithmetic_and_isolated_financial_model' &&
      model.livePolicyApproved === false && FLAGS.every(flag => model[flag] === false));
    checks(model.checks, ['arithmetic_only', 'isolated_financial_model'], ['PASS', 'FAIL']);

    const passed = model.checks.filter(row => row.status === 'PASS').length;
    const failed = model.checks.length - passed;
    const summary = model.summary;

    requireValue(isObject(summary) && summary.total === model.checks.length &&
      summary.passed === passed && summary.failed === failed &&
      summary.arithmetic === model.checks.filter(row => row.scope === 'arithmetic_only').length &&
      summary.model === model.checks.filter(row => row.scope === 'isolated_financial_model').length &&
      model.status === (failed ? 'FAIL' : 'PASS'));

    const policy = model.policyAssumptions;

    requireValue(isObject(policy) && [null, 'first_monthly_payment', 'monthly_or_paid_founder'].includes(policy.qualification) &&
      [null, 'award_created_at'].includes(policy.holdStart) &&
      [null, 'equal_all_eligible_founders'].includes(policy.poolSplit) &&
      (policy.poolAnchor === null || text(policy.poolAnchor, 40)));
    requireValue(Array.isArray(model.limitations) && model.limitations.length > 0 &&
      model.limitations.length <= 20 && model.limitations.every(item => text(item)));

    checks(report.database, ['connectivity_only'], ['PASS', 'FAIL'], 40);
    checks(report.stripeChecks, ['sandbox_configuration'], ['PASS', 'FAIL', 'NOT_RUN'], 3);

    requireValue(isObject(config) && typeof config.available === 'boolean');
    checks(config.checks, ['configuration_only'], ['PASS', 'FAIL', 'BLOCKED', 'NOT_VERIFIED'], 30);

    if (config.available) {
      requireValue(typeof config.financialProcessingEnabled === 'boolean' && typeof config.payoutsEnabled === 'boolean' &&
        [null, true, false].includes(config.expectedStripeLivemode) && config.settingsChanged === false);
    } else {
      requireValue(config.financialProcessingEnabled === null && config.payoutsEnabled === null &&
        config.expectedStripeLivemode === null);
    }

    requireValue(isObject(report.endToEnd) && report.endToEnd.status === 'NOT_RUN' &&
      report.endToEnd.scope === 'integration' && text(report.endToEnd.evidence));

    requireValue(isObject(report.confirmedOwnerRules) && Object.keys(report.confirmedOwnerRules).length > 0 &&
      Object.keys(report.confirmedOwnerRules).length <= 20 && Object.values(report.confirmedOwnerRules).every(value => text(value)));
    requireValue(Array.isArray(report.ownerDecisions) && report.ownerDecisions.length <= 20 &&
      report.ownerDecisions.every(row => isObject(row) && text(row.id, 150) && text(row.question)));

    const totals = Object.fromEntries(STATUSES.map(status => [status, 0]));

    for (const row of [
      ...source.checks,
      ...model.checks,
      ...report.database,
      ...config.checks,
      ...report.stripeChecks,
    ]) {
      totals[row.status]++;
    }

    requireValue(isObject(report.summary) && STATUSES.every(status =>
      count(report.summary[status]) && report.summary[status] === totals[status]));
    requireValue(report.overallStatus === (totals.FAIL || totals.BLOCKED ? 'REVIEW_REQUIRED' : 'INCOMPLETE'));

    return report;
  }

  function accessToken() {
    for (const name of ['sessionStorage', 'localStorage']) {
      try {
        const value = window[name].getItem('cardleo_admin_access_token');

        if (typeof value === 'string' && value.trim()) {
          // Never send malformed or oversized values as headers.
          return value.length <= 10000 && !/[\s,]/.test(value) ? value : '';
        }
      } catch {
        /* Storage may be unavailable. */
      }
    }

    return '';
  }

  function boot() {
    if (window[OWNER] || document.body?.dataset.financialTesterPageVersion !== '65' ||
      document.body?.dataset.financialTesterController !== 'external') return;

    const nodes = Object.fromEntries(
      REQUIRED.map(id => [id, document.getElementById(id)])
    );

    if (Object.values(nodes).some(node => !node)) return;

    let serial = 0;
    let controller = null;
    let busy = false;
    let suspended = false;
    let loadedToken = '';

    const write = (id, value) => {
      nodes[id].textContent = value;
    };

    function notice(message, error = false) {
      write('message', message);
      nodes.message.className = error ? 'notice error' : 'notice';
    }

    function controls() {
      nodes.run.disabled = busy || suspended;
      nodes.run.textContent = busy ? 'Running diagnostics…' : 'Run diagnostics';
      nodes.results.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    function clear() {
      nodes.results.hidden = true;
      loadedToken = '';

      for (const id of [
        'source',
        'integration',
        'scenarios',
        'configuration',
        'confirmed',
        'decisions',
        'model-limitations',
      ]) {
        nodes[id].replaceChildren();
      }

      write('model-pass-count', '—');
      write('model-fail-count', '—');
      write('checked-at', 'No current diagnostic report.');
      write('report-status', 'Not reported');
      write('report-note', 'No current report. Production readiness remains unverified.');
      write('configuration-state', 'Configuration settings not reported.');
      write('snapshot', 'No current source snapshot.');
      write('model-policy', 'No model assumptions reported.');
    }

    function list(target, values) {
      const elements = values.map(value => {
        const li = document.createElement('li');
        li.textContent = value;
        return li;
      });

      nodes[target].replaceChildren(...elements);
    }

    function table(target, rows, title) {
      const wrap = document.createElement('div');
      wrap.className = 'scroll';
      wrap.setAttribute('tabindex', '0');
      wrap.setAttribute('aria-label', `${title}, scroll horizontally if needed`);

      const element = document.createElement('table');
      element.setAttribute('aria-label', title);

      const thead = document.createElement('thead');
      const header = document.createElement('tr');

      for (const label of ['Check', 'Result', 'Scope', 'Evidence / next action']) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.textContent = label;
        header.append(th);
      }

      thead.append(header);
      element.append(thead);

      const tbody = document.createElement('tbody');

      for (const row of rows) {
        const tr = document.createElement('tr');
        const evidence = row.evidence ||
          `Expected: ${String(row.expected)}. Actual: ${String(row.actual)}. Values use the units stated in the check title; monetary values are USD cents.`;

        for (const [index, value] of [
          row.title,
          row.status,
          SCOPES[row.scope],
          evidence,
        ].entries()) {
          const td = document.createElement('td');
          td.textContent = value;

          if (index === 1) td.className = row.status;

          if (index === 3 && row.action) {
            const small = document.createElement('small');
            small.textContent = row.action;
            td.append(small);
          }

          tr.append(td);
        }

        tbody.append(tr);
      }

      element.append(tbody);
      wrap.append(element);
      nodes[target].replaceChildren(wrap);
    }

    function render(report) {
      table('source', report.sourceReview.checks, 'Source review findings');

      table(
        'configuration',
        report.configuration.checks,
        'Stored financial configuration checks'
      );

      table(
        'integration',
        [
          ...report.stripeChecks,
          ...report.database,
          {
            id: 'end-to-end',
            title: 'End-to-end payment verification',
            ...report.endToEnd,
          },
        ],
        'Test prices and database connectivity'
      );

      table(
        'scenarios',
        report.scenarios.checks,
        'Arithmetic and isolated financial model assertions'
      );

      write(
        'checked-at',
        `Report received: ${new Intl.DateTimeFormat(undefined, {
          dateStyle: 'medium',
          timeStyle: 'long',
        }).format(new Date(report.generatedAt))}. Re-run after configuration or code changes.`
      );

      write(
        'report-status',
        report.overallStatus === 'REVIEW_REQUIRED'
          ? 'Review required'
          : 'Verification incomplete'
      );

      write('report-note', report.note);
      write('model-pass-count', String(report.scenarios.summary.passed));
      write('model-fail-count', String(report.scenarios.summary.failed));

      const metricHelp = nodes['model-pass-count'].parentElement?.querySelector('small');

      if (metricHelp) {
        metricHelp.textContent =
          `${report.scenarios.summary.total} arithmetic and model assertions reported`;
      }

      const config = report.configuration;

      const flag = value =>
        value === true
          ? 'Enabled'
          : value === false
            ? 'Disabled'
            : 'Unknown';

      const mode =
        config.expectedStripeLivemode === false
          ? 'Test'
          : config.expectedStripeLivemode === true
            ? 'Live'
            : 'Unset';

      write(
        'configuration-state',
        config.available
          ? `Financial processing: ${flag(config.financialProcessingEnabled)}. Payouts: ${flag(config.payoutsEnabled)}. Database expected Stripe mode: ${mode}. This page changed no settings.`
          : 'Configuration could not be verified. Financial processing and payout settings are unknown.'
      );

      write(
        'snapshot',
        `Bundled source snapshot: ${report.sourceReview.sourceFingerprint}. Freshness is unverified. Regenerate File 63 with File 62 after financial source changes.`
      );

      const p = report.scenarios.policyAssumptions;

      write(
        'model-policy',
        `Test assumptions only — qualification: ${p.qualification ?? 'unresolved'}; hold start: ${p.holdStart ?? 'unresolved'}; pool split: ${p.poolSplit ?? 'unresolved'}; pool anchor: ${p.poolAnchor ?? 'unresolved'}. These do not approve live policy or resolve cross-state allocation.`
      );

      const limitations = document.createElement('ul');
      limitations.className = 'rules';

      for (const value of report.scenarios.limitations) {
        const li = document.createElement('li');
        li.textContent = value;
        limitations.append(li);
      }

      nodes['model-limitations'].replaceChildren(limitations);

      list('confirmed', Object.values(report.confirmedOwnerRules));
      list('decisions', report.ownerDecisions.map(row => row.question));

      nodes.results.hidden = false;
    }

    function invalidate(message, login = false) {
      serial++;
      controller?.abort();
      controller = null;
      busy = false;

      clear();
      nodes.login.hidden = !login;
      controls();
      notice(message, login);
    }

    async function load() {
      if (suspended) return;

      const request = ++serial;
      controller?.abort();

      clear();
      nodes.login.hidden = true;

      const token = accessToken();

      if (!token) {
        busy = false;
        controls();
        nodes.login.hidden = false;

        notice(
          'Administrator sign-in required. Sign in with rewards-management and audit-log permissions.',
          true
        );

        return;
      }

      const current = new AbortController();
      controller = current;
      busy = true;
      controls();

      notice(
        'Running read-only diagnostics. No charges, payouts or evidence writes are being requested.'
      );

      let timer;

      try {
        const operation = (async () => {
          const response = await fetch(ENDPOINT, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
            },
            credentials: 'omit',
            cache: 'no-store',
            redirect: 'error',
            signal: current.signal,
          });

          if (request !== serial || suspended) return null;

          if ([401, 403].includes(response.status)) {
            throw new Error('LOGIN_REQUIRED');
          }

          if (response.status === 404) {
            throw new Error('TESTER_DISABLED');
          }

          if (response.status === 429) {
            throw new Error('RATE_LIMITED');
          }

          if (!response.ok) {
            throw new Error('REQUEST_FAILED');
          }

          if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
            throw new Error('INVALID_REPORT');
          }

          const body = await response.text();

          if (body.length > MAX_RESPONSE) {
            throw new Error('INVALID_REPORT');
          }

          return validate(JSON.parse(body));
        })();

        const report = await Promise.race([
          operation,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              current.abort();
              reject(new Error('REQUEST_TIMEOUT'));
            }, TIMEOUT_MS);
          }),
        ]);

        if (request !== serial || suspended || !report) return;

        if (accessToken() !== token) {
          invalidate(
            'Administrator session changed. Sign in again before loading another report.',
            true
          );
          return;
        }

        render(report);
        loadedToken = token;

        notice(
          'Diagnostics completed. Review each check and its scope. Production readiness remains unverified; no real charges or payouts were executed.'
        );
      } catch (error) {
        if (request !== serial || suspended) return;

        clear();

        const messages = {
          LOGIN_REQUIRED:
            'A verified administrator account with rewards-management and audit-log permissions is required. Sign in again.',
          TESTER_DISABLED:
            'The tester is disabled or unavailable on this deployment. Check its configuration before retrying.',
          RATE_LIMITED:
            'Too many diagnostic requests. Wait briefly, then run diagnostics again.',
          REQUEST_TIMEOUT:
            'Diagnostics timed out. Previous results were cleared. You can retry this read-only request.',
          INVALID_REPORT:
            'The diagnostic response could not be verified. Update the tester API and page together, then retry.',
        };

        nodes.login.hidden = error.message !== 'LOGIN_REQUIRED';

        notice(
          messages[error.message] ||
            'Diagnostics could not complete. Previous results were cleared. Check configuration and try again.',
          true
        );
      } finally {
        clearTimeout(timer);

        if (request === serial) {
          busy = false;
          controller = null;
          controls();
        }
      }
    }

    function checkSession() {
      if (loadedToken && loadedToken !== accessToken()) {
        invalidate(
          'Administrator session changed. Sign in again to load a fresh report.',
          true
        );
      }
    }

    window[OWNER] = Object.freeze({
      version: 66,
      mode: 'external-66',
      reload: load,
    });

    nodes.run.addEventListener('click', load);

    window.addEventListener('storage', event => {
      if (event.key === null || event.key === 'cardleo_admin_access_token') {
        if (busy) {
          invalidate(
            'Administrator session storage changed. Run diagnostics again after signing in.',
            true
          );
        } else {
          checkSession();
        }
      }
    });

    window.addEventListener('focus', checkSession);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkSession();
    });

    window.addEventListener('pagehide', () => {
      suspended = true;
      invalidate('Diagnostic results cleared when leaving this page.');
    });

    window.addEventListener('pageshow', () => {
      suspended = false;
      controls();
      checkSession();
    });

    clear();
    controls();

    notice(
      'Sign in through the administrator login, then run diagnostics. No checks have run on this page yet.'
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();