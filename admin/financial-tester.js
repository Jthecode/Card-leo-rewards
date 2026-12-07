/**
 * ============================================================
 * CARD LEO REWARDS
 * FILE 127 — ADMIN PLATFORM TESTING CONTROLLER
 * ============================================================
 *
 * Path: admin/financial-tester.js
 *
 * Required:
 * - File 126: admin/financial-tester.html
 * - File 124: api/admin/financial-tester.js
 * - File 125: api/admin/financial-test-runs.js
 * - Files 118–123: Interactive testing APIs
 *
 * Interactive member and financial testing requires
 * a verified, isolated staging environment.
 * ============================================================
 */

(() => {
  "use strict";

  const OWNER = "CardLeoFinancialTester";

  const REQUIRED = [
    "run",
    "login",
    "message",
    "results",
    "checked-at",
    "report-status",
    "report-note",
    "model-pass-count",
    "model-fail-count",
    "configuration-state",
    "configuration",
    "integration",
    "model-policy",
    "model-limitations",
    "scenarios",
    "snapshot",
    "source",
    "confirmed",
    "decisions"
  ];

  const ENDPOINT =
    "/api/admin/financial-tester";

  const TIMEOUT_MS = 45000;

  const MAX_RESPONSE =
    2 * 1024 * 1024;

  const FLAGS = [
    "readyForProduction",
    "productionVerified",
    "providerVerified",
    "databaseVerified",
    "stripeSandboxExecuted",
    "realPaymentsExecuted"
  ];

  const STATUSES = [
    "PASS",
    "FAIL",
    "BLOCKED",
    "NOT_RUN",
    "NOT_VERIFIED"
  ];

  const SCOPES = {
    source_review: "Source text only",
    arithmetic_only: "Arithmetic",
    isolated_financial_model: "In-memory model",
    connectivity_only: "Table access only",
    configuration_only: "Stored configuration",
    sandbox_configuration: "Test price configuration",
    integration: "Integration not executed"
  };

  /* ========================================================
     SHARED VALIDATION
  ======================================================== */

  const isObject = value =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);

  const text = (value, max = 6000) =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max;

  const count = value =>
    Number.isSafeInteger(value) &&
    value >= 0;

  const scalar = value =>
    value === null ||
    typeof value === "boolean" ||
    (
      typeof value === "number" &&
      Number.isSafeInteger(value)
    ) ||
    text(value, 1000);

  function requireValue(valid) {
    if (!valid) {
      throw new Error("INVALID_REPORT");
    }
  }

  function checks(
    rows,
    scopes,
    statuses = STATUSES,
    maximum = 500
  ) {
    requireValue(
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.length <= maximum
    );

    const ids = new Set();

    for (const row of rows) {
      requireValue(
        isObject(row) &&
        text(row.id, 150) &&
        !ids.has(row.id) &&
        text(row.title, 1000) &&
        statuses.includes(row.status) &&
        scopes.includes(row.scope)
      );

      ids.add(row.id);

      requireValue(
        row.evidence === undefined ||
        text(row.evidence)
      );

      requireValue(
        row.action === undefined ||
        text(row.action)
      );

      if (scopes.includes("arithmetic_only")) {
        requireValue(
          scalar(row.actual) &&
          scalar(row.expected)
        );

        requireValue(
          row.status === (
            Object.is(
              row.actual,
              row.expected
            )
              ? "PASS"
              : "FAIL"
          )
        );

      } else {
        requireValue(text(row.evidence));
      }
    }
  }

  /* ========================================================
     VALIDATE FINANCIAL DIAGNOSTICS
  ======================================================== */

  function validate(report) {
    requireValue(
      isObject(report) &&
      report.ok === true &&
      report.success === true &&
      report.authenticated === true &&
      report.readOnly === true &&
      report.modelEvidenceSaved === false
    );

    requireValue(
      FLAGS.every(
        flag => report[flag] === false
      )
    );

    requireValue(
      text(report.generatedAt, 40) &&
      Number.isFinite(
        Date.parse(report.generatedAt)
      ) &&
      new Date(report.generatedAt)
        .toISOString() === report.generatedAt
    );

    requireValue(text(report.note));

    const source = report.sourceReview;
    const model = report.scenarios;
    const config = report.configuration;

    requireValue(
      isObject(source) &&
      source.scope === "source_review_snapshot" &&
      source.auditVersion === 2 &&
      source.ready === false &&
      source.productionVerified === false &&
      source.providerVerified === false &&
      source.databaseVerified === false &&
      source.testsExecuted === false &&
      source.realPaymentsExecuted === false &&
      source.freshness === "NOT_VERIFIED" &&
      /^[a-f0-9]{64}$/.test(
        source.sourceFingerprint
      )
    );

    checks(
      source.checks,
      ["source_review"],
      ["BLOCKED", "NOT_VERIFIED"],
      100
    );

    requireValue(
      isObject(model) &&
      model.scope ===
        "arithmetic_and_isolated_financial_model" &&
      model.livePolicyApproved === false &&
      FLAGS.every(flag => model[flag] === false)
    );

    checks(
      model.checks,
      [
        "arithmetic_only",
        "isolated_financial_model"
      ],
      ["PASS", "FAIL"]
    );

    const passed = model.checks.filter(
      row => row.status === "PASS"
    ).length;

    const failed =
      model.checks.length - passed;

    const summary = model.summary;

    requireValue(
      isObject(summary) &&
      summary.total === model.checks.length &&
      summary.passed === passed &&
      summary.failed === failed &&
      summary.arithmetic === model.checks.filter(
        row => row.scope === "arithmetic_only"
      ).length &&
      summary.model === model.checks.filter(
        row => row.scope === "isolated_financial_model"
      ).length &&
      model.status === (
        failed ? "FAIL" : "PASS"
      )
    );

    const policy = model.policyAssumptions;

    requireValue(
      isObject(policy) &&
      [
        null,
        "first_monthly_payment",
        "monthly_or_paid_founder"
      ].includes(policy.qualification) &&
      [
        null,
        "award_created_at"
      ].includes(policy.holdStart) &&
      [
        null,
        "equal_all_eligible_founders"
      ].includes(policy.poolSplit) &&
      (
        policy.poolAnchor === null ||
        text(policy.poolAnchor, 40)
      )
    );

    requireValue(
      Array.isArray(model.limitations) &&
      model.limitations.length > 0 &&
      model.limitations.length <= 20 &&
      model.limitations.every(item => text(item))
    );

    checks(
      report.database,
      ["connectivity_only"],
      ["PASS", "FAIL"],
      40
    );

    checks(
      report.stripeChecks,
      ["sandbox_configuration"],
      ["PASS", "FAIL", "NOT_RUN"],
      3
    );

    requireValue(
      isObject(config) &&
      typeof config.available === "boolean"
    );

    checks(
      config.checks,
      ["configuration_only"],
      [
        "PASS",
        "FAIL",
        "BLOCKED",
        "NOT_VERIFIED"
      ],
      30
    );

    if (config.available) {
      requireValue(
        typeof config.financialProcessingEnabled === "boolean" &&
        typeof config.payoutsEnabled === "boolean" &&
        [null, true, false].includes(
          config.expectedStripeLivemode
        ) &&
        config.settingsChanged === false
      );

    } else {
      requireValue(
        config.financialProcessingEnabled === null &&
        config.payoutsEnabled === null &&
        config.expectedStripeLivemode === null
      );
    }

    requireValue(
      isObject(report.endToEnd) &&
      report.endToEnd.status === "NOT_RUN" &&
      report.endToEnd.scope === "integration" &&
      text(report.endToEnd.evidence)
    );

    requireValue(
      isObject(report.confirmedOwnerRules) &&
      Object.keys(report.confirmedOwnerRules).length > 0 &&
      Object.keys(report.confirmedOwnerRules).length <= 20 &&
      Object.values(report.confirmedOwnerRules)
        .every(value => text(value))
    );

    requireValue(
      Array.isArray(report.ownerDecisions) &&
      report.ownerDecisions.length <= 20 &&
      report.ownerDecisions.every(
        row =>
          isObject(row) &&
          text(row.id, 150) &&
          text(row.question)
      )
    );

    const totals = Object.fromEntries(
      STATUSES.map(status => [status, 0])
    );

    for (const row of [
      ...source.checks,
      ...model.checks,
      ...report.database,
      ...config.checks,
      ...report.stripeChecks
    ]) {
      totals[row.status]++;
    }

    requireValue(
      isObject(report.summary) &&
      STATUSES.every(
        status =>
          count(report.summary[status]) &&
          report.summary[status] === totals[status]
      )
    );

    requireValue(
      report.overallStatus === (
        totals.FAIL || totals.BLOCKED
          ? "REVIEW_REQUIRED"
          : "INCOMPLETE"
      )
    );

    return report;
  }

  /* ========================================================
     ADMIN SESSION
  ======================================================== */

  function accessToken() {
    for (const name of [
      "sessionStorage",
      "localStorage"
    ]) {
      try {
        const value = window[name].getItem(
          "cardleo_admin_access_token"
        );

        if (
          typeof value === "string" &&
          value.trim()
        ) {
          return (
            value.length <= 10000 &&
            !/[\s,]/.test(value)
          )
            ? value
            : "";
        }

      } catch {
        // Storage may be unavailable.
      }
    }

    return "";
  }

  /* ========================================================
     INTERACTIVE TESTING CENTER
  ======================================================== */

  function createTestingCenter() {
    if (
      document.body.dataset.testingCenterVersion !== "126"
    ) {
      return null;
    }

    const get = id =>
      document.getElementById(id);

    const n = id =>
      get("testing-" + id);

    const h = id =>
      get("history-" + id);

    const endpoints = {
      members:
        "/api/admin/testing-members",

      referrals:
        "/api/admin/testing-referrals",

      payments:
        "/api/admin/testing-payments",

      payouts:
        "/api/admin/testing-payouts",

      reset:
        "/api/admin/testing-reset",

      history:
        "/api/admin/financial-test-runs"
    };

    const uuid =
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

    const money = cents =>
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD"
      }).format(cents / 100);

    let token = "";
    let ready = false;
    let busy = false;
    let generation = 0;

    let scenario = null;
    let roster = [];
    let snapshot = null;

    let cursor = null;
    let selectedRun = null;

    const pending = new Map();

    let controller = null;

    const value = id =>
      n(id).value;

    const show = (
      node,
      message,
      error = false
    ) => {
      node.textContent = message;

      node.className = error
        ? "notice error"
        : "notice";
    };

    const json = (node, data) => {
      node.textContent =
        JSON.stringify(data, null, 2);
    };

    function assert(valid, message) {
      if (!valid) {
        throw new Error(message);
      }
    }

    /* ======================================================
       SAFE DOM RENDERING
    ====================================================== */

    function select(
      node,
      items,
      placeholder,
      selected = node.value
    ) {
      function option(label, id) {
        const element =
          document.createElement("option");

        element.value = id;
        element.textContent = label;

        return element;
      }

      node.replaceChildren(
        option(placeholder, ""),
        ...items.map(
          item => option(item.label, item.id)
        )
      );

      node.value = items.some(
        item => item.id === selected
      )
        ? selected
        : "";
    }

    function row(target, cells) {
      const tr =
        document.createElement("tr");

      for (const cell of cells) {
        const td =
          document.createElement("td");

        if (typeof cell === "string") {
          td.textContent = cell;
        } else {
          td.append(cell);
        }

        tr.append(td);
      }

      target.append(tr);
    }

    function button(label, action) {
      const element =
        document.createElement("button");

      element.type = "button";
      element.className = "button";
      element.textContent = label;

      element.addEventListener(
        "click",
        action
      );

      return element;
    }

    /* ======================================================
       MEMBER LOGIN AND REFERRAL LINKS
    ====================================================== */

    function links(member) {
      const box =
        document.createElement("div");

      box.className = "actions";

      for (const [label, url] of [
        ["Log in", member.loginUrl],
        ["Referral link", member.referralUrl]
      ]) {
        if (typeof url !== "string") {
          continue;
        }

        const parsed = new URL(
          url,
          window.location.origin
        );

        if (
          parsed.origin !== window.location.origin ||
          ![
            "/login.html",
            "/signup.html"
          ].includes(parsed.pathname)
        ) {
          continue;
        }

        const link =
          document.createElement("a");

        link.href = parsed.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = label;

        box.append(link);
      }

      return box;
    }

    /* ======================================================
       CONTROL AVAILABILITY
    ====================================================== */

    function controls() {
      n("controls").disabled =
        !ready || busy;

      n("active-controls").disabled =
        !ready ||
        busy ||
        scenario?.status !== "active";

      n("refresh-results").disabled =
        !ready ||
        busy ||
        !uuid.test(value("scenario"));

      for (const id of [
        "export",
        "load-profile"
      ]) {
        n(id).disabled =
          !ready || busy || !scenario;
      }

      h("controls").disabled =
        !token || busy;

      h("more").disabled =
        busy || !cursor;

      h("export").disabled =
        busy || !selectedRun;
    }

    function clearCredentials() {
      n("credentials").hidden = true;

      n("credentials-rows")
        .replaceChildren();
    }

    function clearScenario() {
      scenario = null;
      roster = [];
      snapshot = null;

      clearCredentials();

      n("scenario-info").textContent =
        "Select a scenario.";

      n("clock").textContent = "—";

      for (const id of [
        "members",
        "active",
        "collected",
        "rewards",
        "pool",
        "paid"
      ]) {
        n("total-" + id).textContent = "—";
      }

      for (const id of [
        "referrer",
        "referred",
        "payment-member",
        "profile-member",
        "award"
      ]) {
        select(
          n(id),
          [],
          "Select item"
        );
      }

      n("member-rows").replaceChildren();

      n("profile").textContent =
        "No member selected.";

      n("operation-result").textContent =
        "No simulation requested.";

      n("archive-confirm").checked = false;

      controls();
    }

    function reset() {
      generation++;

      controller?.abort();

      controller = null;

      token = "";
      ready = false;
      busy = false;

      pending.clear();

      clearScenario();

      select(
        n("scenario"),
        [],
        "Select a scenario"
      );

      cursor = null;
      selectedRun = null;

      h("rows").replaceChildren();

      h("detail").textContent =
        "Select a saved test.";

      h("fixture").value = "";

      h("confirm").checked = false;

      n("status").textContent =
        "Awaiting verification";

      show(
        n("message"),
        "Run diagnostics to verify staging access."
      );

      show(
        h("message"),
        "Run diagnostics to enable test history."
      );

      controls();
    }

    /* ======================================================
       VERIFY TESTING ACCESS
    ====================================================== */

    function enable(
      report,
      verifiedToken
    ) {
      token = verifiedToken;

      const interactive =
        report.interactiveTesting;

      ready =
        interactive?.enabled === true &&
        interactive.ready === true &&
        interactive.simulated === true &&
        interactive.status === "READY";

      n("status").textContent = ready
        ? "Verified staging"
        : "Unavailable";

      show(
        n("message"),
        ready
          ? "Choose or create a test scenario."
          : "Interactive staging configuration or permissions could not be verified."
      );

      show(
        h("message"),
        "Load saved tests or run a model fixture."
      );

      controls();
    }

    /* ======================================================
       AUTHENTICATED TESTING API REQUESTS
    ====================================================== */

    async function api(
      name,
      query = {},
      body
    ) {
      const current = generation;
      const requestToken = token;

      assert(
        token &&
        accessToken() === token,
        "Administrator session changed. Run diagnostics again."
      );

      assert(
        name === "history" || ready,
        "Staging testing is unavailable."
      );

      const url =
        endpoints[name] +
        (
          Object.keys(query).length
            ? "?" + new URLSearchParams(query)
            : ""
        );

      const abort =
        new AbortController();

      controller = abort;

      let timer;

      try {
        const operation = (async () => {
          const headers = {
            Authorization:
              "Bearer " + requestToken,

            Accept:
              "application/json"
          };

          if (body) {
            headers["Content-Type"] =
              "application/json";
          }

          const res = await fetch(url, {
            method: body ? "POST" : "GET",

            headers,

            ...(
              body
                ? {
                    body: JSON.stringify(body)
                  }
                : {}
            ),

            credentials: "omit",
            cache: "no-store",
            redirect: "error",
            signal: abort.signal
          });

          assert(
            current === generation &&
            requestToken === accessToken(),
            "Administrator session changed."
          );

          if (
            res.status === 401 ||
            res.status === 403
          ) {
            reset();

            throw new Error(
              "Administrator authorization expired. Run diagnostics again."
            );
          }

          assert(
            res.headers.get("content-type")
              ?.includes("application/json"),
            "Unexpected server response."
          );

          const raw = await res.text();

          assert(
            raw.length <= 16 * 1024 * 1024,
            "Response exceeds display limit."
          );

          const data = JSON.parse(raw);

          assert(
            res.ok &&
            data.success === true &&
            data.ok === true,

            typeof data.code === "string"
              ? "Request failed (" +
                data.code.slice(0, 100) +
                "). Retry the same operation."
              : "Request failed."
          );

          assert(
            current === generation &&
            requestToken === accessToken(),
            "Administrator session changed."
          );

          if (name !== "history") {
            assert(
              data.simulated === true,
              "Simulation response could not be verified."
            );
          }

          return data;
        })();

        return await Promise.race([
          operation,

          new Promise((_, reject) => {
            timer = setTimeout(() => {
              abort.abort();

              reject(
                new Error(
                  "Request timed out. Retry the same operation."
                )
              );
            }, TIMEOUT_MS);
          })
        ]);

      } finally {
        clearTimeout(timer);

        if (controller === abort) {
          controller = null;
        }
      }
    }

    /* ======================================================
       ACTION EXECUTION
    ====================================================== */

    function run(action, history = false) {
      return async () => {
        if (
          busy ||
          !token ||
          (!history && !ready)
        ) {
          return;
        }

        if (accessToken() !== token) {
          reset();
          return;
        }

        const current = generation;

        const message = history
          ? h("message")
          : n("message");

        busy = true;

        controls();

        show(message, "Working…");

        try {
          await action();

          if (current === generation) {
            show(message, "Completed.");
          }

        } catch (error) {
          if (current === generation) {
            show(
              message,
              error.message ||
                "Request could not be confirmed.",
              true
            );
          }

        } finally {
          if (current === generation) {
            busy = false;

            controls();
          }
        }
      };
    }

    function bind(
      id,
      action,
      history = false
    ) {
      const element = history
        ? h(id)
        : n(id);

      element.addEventListener(
        "click",
        run(action, history)
      );
    }

    /* ======================================================
       RETRY PROTECTION
    ====================================================== */

    async function mutate(
      endpoint,
      input,
      prepare = data => ({
        ...data,
        requestId: crypto.randomUUID()
      })
    ) {
      const key =
        endpoint + ":" + JSON.stringify(input);

      let body = pending.get(key);

      if (!body) {
        body = prepare(input);

        pending.set(key, body);
      }

      const result = await api(
        endpoint,
        {},
        body
      );

      pending.delete(key);

      return {
        result,
        body
      };
    }

    /* ======================================================
       LOAD EXISTING TEST SCENARIOS
    ====================================================== */

    async function loadScenarios(
      preferred = value("scenario")
    ) {
      const data = await api("members");

      assert(
        Array.isArray(data.scenarios),
        "Invalid scenarios."
      );

      select(
        n("scenario"),

        data.scenarios.map(item => ({
          id: item.id,

          label:
            item.name +
            " (" +
            item.status +
            ")"
        })),

        "Select a scenario",

        preferred
      );

      if (value("scenario")) {
        await refresh();
      } else {
        clearScenario();
      }
    }

    function scenarioId() {
      const id = value("scenario");

      assert(
        uuid.test(id),
        "Select a scenario first."
      );

      return id;
    }

    /* ======================================================
       LOAD MEMBERS AND FINANCIAL MODEL
    ====================================================== */

    async function refresh() {
      const id = scenarioId();

      scenario = null;

      controls();

      const members = await api(
        "members",
        {
          scenarioId: id
        }
      );

      const model = await api(
        "payments",
        {
          scenarioId: id
        }
      );

      assert(
        members.scenario?.id === id &&
        Array.isArray(members.members) &&
        model.scenarioId === id &&
        model.snapshot?.scope ===
          "isolated_financial_model" &&
        model.snapshot.productionVerified === false &&
        model.snapshot.providerVerified === false &&
        model.snapshot.databaseVerified === false &&
        Array.isArray(model.snapshot.members) &&
        Array.isArray(model.snapshot.awards),

        "Invalid scenario results."
      );

      const nextRoster =
        members.members;

      const nextSnapshot =
        model.snapshot;

      const byId = new Map(
        nextRoster.map(member => [
          "sim_" + member.id,
          member
        ])
      );

      const models = new Map(
        nextSnapshot.members.map(member => [
          member.id,
          member
        ])
      );

      assert(
        nextRoster.every(
          member =>
            member.simulated === true &&
            member.scenarioId === id &&
            uuid.test(member.id) &&
            models.has(
              "sim_" + member.id
            )
        ) &&
        models.size === nextRoster.length,

        "Invalid test roster."
      );

      scenario = members.scenario;

      roster = nextRoster;

      snapshot = nextSnapshot;

      function name(member) {
        return member
          ? member.firstName +
            " " +
            member.lastName +
            " (#" +
            member.slotNumber +
            ")"
          : "—";
      }

      const options = roster.map(
        member => ({
          id: member.id,
          label: name(member)
        })
      );

      for (const key of [
        "referrer",
        "referred",
        "payment-member",
        "profile-member"
      ]) {
        select(
          n(key),
          options,
          "Select member"
        );
      }

      select(
        n("award"),

        snapshot.awards.map(award => ({
          id: award.id,

          label:
            name(
              byId.get(award.memberId)
            ) +
            " · " +
            award.kind +
            " · " +
            money(award.amountCents)
        })),

        "Select reward award"
      );

      n("scenario-info").textContent =
        scenario.name +
        " · " +
        scenario.status;

      n("clock").textContent =
        snapshot.now + " (UTC)";

      /* ====================================================
         SCENARIO FINANCIAL TOTALS
      ==================================================== */

      const totals = snapshot.totals;

      n("total-members").textContent =
        String(roster.length);

      n("total-active").textContent =
        String(
          snapshot.members.filter(
            item => item.benefitsActive
          ).length
        );

      n("total-collected").textContent =
        money(
          totals.enrollmentCollectedCents +
          totals.monthlyCollectedCents +
          totals.founderCollectedCents
        );

      n("total-rewards").textContent =
        money(
          snapshot.awards.reduce(
            (sum, award) =>
              sum + award.amountCents,
            0
          )
        );

      n("total-pool").textContent =
        money(
          totals.poolContributedCents
        );

      n("total-paid").textContent =
        money(
          totals.simulatedPaidCents
        );

      /* ====================================================
         MEMBER COMMISSION TABLE
      ==================================================== */

      n("member-rows").replaceChildren();

      for (const member of roster) {
        const model = models.get(
          "sim_" + member.id
        );

        function earned(kind) {
          return snapshot.awards
            .filter(
              award =>
                award.memberId === model.id &&
                award.kind === kind
            )
            .reduce(
              (sum, award) =>
                sum + award.amountCents,
              0
            );
        }

        const direct = earned("direct");

        const second = earned("second_level");

        const extra =
          earned("bonus") +
          earned("founder_pool");

        const membershipStatus =
          model.benefitsActive
            ? "Active"
            : model.missedPeriods.length
              ? "Suspended"
              : "Pending";

        row(
          n("member-rows"),

          [
            name(member) +
              " · " +
              member.email,

            model.membershipType +
              " · " +
              membershipStatus,

            name(
              byId.get(model.referrerId)
            ),

            money(direct),

            money(second),

            money(extra),

            money(
              direct + second + extra
            ),

            links(member)
          ]
        );
      }

      controls();
    }

    /* ======================================================
       GENERATE UNIQUE TEST PASSWORDS
    ====================================================== */

    function password() {
      const bytes = crypto.getRandomValues(
        new Uint8Array(24)
      );

      return "Qa7!" + Array.from(
        bytes,

        byte =>
          byte
            .toString(16)
            .padStart(2, "0")

      ).join("");
    }

    /* ======================================================
       SCENARIO EVENTS
    ====================================================== */

    bind(
      "refresh",
      () => loadScenarios()
    );

    bind(
      "refresh-results",
      refresh
    );

    n("scenario").addEventListener(
      "change",

      run(async () => {
        clearScenario();

        if (value("scenario")) {
          await refresh();
        }
      })
    );

    bind(
      "create-scenario",

      async () => {
        const name =
          value("scenario-name").trim();

        assert(
          name &&
          name.length <= 150,

          "Enter a scenario name."
        );

        const { result } = await mutate(
          "members",

          {
            action: "create_scenario",
            name
          },

          input => ({
            ...input,

            scenarioId:
              crypto.randomUUID()
          })
        );

        n("scenario-name").value = "";

        await loadScenarios(
          result.scenario.id
        );
      }
    );

    /* ======================================================
       CREATE UP TO 50 TEST MEMBERS
    ====================================================== */

    bind(
      "create-members",

      async () => {
        const start =
          Number(value("start-slot"));

        const amount =
          Number(value("member-count"));

        const firstName =
          value("first-name").trim();

        const lastName =
          value("last-name").trim();

        const state =
          value("state")
            .trim()
            .toUpperCase();

        assert(
          Number.isInteger(start) &&
          start >= 1 &&
          Number.isInteger(amount) &&
          amount >= 1 &&
          amount <= 50 &&
          start + amount - 1 <= 500,

          "Choose 1–50 slots within 1–500."
        );

        assert(
          firstName &&
          lastName &&
          /^[A-Z]{2}$/.test(state),

          "Enter member names and a state code."
        );

        const input = {
          action: "create_members",

          scenarioId: scenarioId(),

          start,
          amount,
          firstName,
          lastName,
          state,

          membershipType:
            value("membership-type")
        };

        const retryKey =
          "members:" + JSON.stringify(input);

        assert(
          pending.has(retryKey) ||
          !roster.some(
            member =>
              member.slotNumber >= start &&
              member.slotNumber < start + amount
          ),

          "Select unused slots. Retry an unfinished batch with its original fields."
        );

        const {
          result,
          body
        } = await mutate(
          "members",

          input,

          data => ({
            action: data.action,

            scenarioId: data.scenarioId,

            members: Array.from(
              { length: data.amount },

              (_, index) => ({
                slotNumber:
                  data.start + index,

                firstName:
                  data.firstName +
                  " " +
                  (data.start + index),

                lastName:
                  data.lastName,

                state:
                  data.state,

                membershipType:
                  data.membershipType,

                password:
                  password()
              })
            )
          })
        );

        n("credentials-rows")
          .replaceChildren();

        for (const entry of result.members) {
          const member = entry.member;

          const credential =
            body.members.find(
              item =>
                item.slotNumber === member.slotNumber
            );

          assert(
            credential &&
            member.simulated === true,

            "Invalid created member response."
          );

          row(
            n("credentials-rows"),

            [
              String(member.slotNumber),

              member.email,

              credential.password
            ]
          );
        }

        n("credentials").hidden = false;

        n("start-slot").value =
          String(
            Math.min(
              500,
              start + amount
            )
          );

        await refresh();
      }
    );

    bind(
      "clear-credentials",
      async () => clearCredentials()
    );

    /* ======================================================
       LINK MEMBER REFERRAL CHAIN
    ====================================================== */

    bind(
      "link-referral",

      async () => {
        const memberId =
          value("referred");

        const referrerId =
          value("referrer");

        assert(
          uuid.test(memberId) &&
          uuid.test(referrerId) &&
          memberId !== referrerId,

          "Choose two different members."
        );

        const model =
          snapshot?.members.find(
            item =>
              item.id === "sim_" + memberId
          );

        assert(
          model &&
          !model.benefitsActive &&
          !model.paidPeriods.length &&
          !model.missedPeriods.length &&
          !snapshot.members.some(
            item =>
              item.referrerId === model.id
          ),

          "Assign the sponsor before payments or downstream referrals."
        );

        const profile = await api(
          "payments",

          {
            scenarioId: scenarioId(),
            memberId
          }
        );

        assert(
          profile.profile?.member?.id ===
            "sim_" + memberId &&
          Array.isArray(profile.profile.payments) &&
          !profile.profile.payments.length,

          "Assign referrals before recording payments."
        );

        const { result } = await mutate(
          "referrals",

          {
            action: "link_referral",

            scenarioId: scenarioId(),

            memberId,

            referrerId
          }
        );

        json(
          n("operation-result"),
          result
        );

        await refresh();
      }
    );

    /* ======================================================
       EXECUTE SIMULATED FINANCIAL ACTION
    ====================================================== */

    async function financial(
      action,
      fields,
      endpoint = "payments"
    ) {
      const { result } = await mutate(
        endpoint,

        {
          action,

          scenarioId: scenarioId(),

          ...fields
        }
      );

      json(
        n("operation-result"),

        result.result ?? {
          completed: true
        }
      );

      await refresh();
    }

    /* ======================================================
       SIMULATE ENROLLMENT AND MONTHLY PAYMENTS
    ====================================================== */

    bind(
      "simulate-payment",

      async () => {
        const memberId =
          value("payment-member");

        const action =
          value("payment-action");

        assert(
          uuid.test(memberId),

          "Select a member."
        );

        const fields = {
          memberId
        };

        if (
          [
            "monthly_payment",
            "failed_payment"
          ].includes(action)
        ) {
          assert(
            /^20\d{2}-(0[1-9]|1[0-2])$/.test(
              value("period")
            ),

            "Select a billing month."
          );

          fields.period =
            value("period");
        }

        await financial(
          action,
          fields
        );
      }
    );

    /* ======================================================
       ADVANCE SIMULATED CLOCK
    ====================================================== */

    bind(
      "advance-clock",

      async () => {
        const date = new Date(
          value("clock-at") + "Z"
        );

        assert(
          Number.isFinite(date.getTime()),

          "Enter a UTC date and time."
        );

        await financial(
          "advance_clock",

          {
            at: date.toISOString()
          }
        );
      }
    );

    /* ======================================================
       CHECK PAYOUT ELIGIBILITY AND SIMULATE PAYOUT
    ====================================================== */

    for (const [id, action] of [
      [
        "check-payout",
        "payout_check"
      ],

      [
        "simulate-payout",
        "payout_simulation"
      ]
    ]) {
      bind(
        id,

        async () => {
          assert(
            value("award"),

            "Select a reward award."
          );

          await financial(
            action,

            {
              awardId:
                value("award")
            },

            "payouts"
          );
        }
      );
    }

    /* ======================================================
       SIMULATE FOUNDER POOL DISTRIBUTION
    ====================================================== */

    bind(
      "close-pool",

      async () => {
        const start =
          value("pool-start");

        const end =
          value("pool-end");

        assert(
          /^20\d{2}-\d{2}-\d{2}$/.test(start) &&
          /^20\d{2}-\d{2}-\d{2}$/.test(end) &&
          start < end,

          "Choose a valid pool period."
        );

        await financial(
          "pool_close",

          {
            periodStart:
              start + "T00:00:00.000Z",

            periodEnd:
              end + "T00:00:00.000Z"
          },

          "payouts"
        );
      }
    );

    /* ======================================================
       ARCHIVE COMPLETED TEST SCENARIOS
    ====================================================== */

    bind(
      "archive",

      async () => {
        assert(
          n("archive-confirm").checked,

          "Confirm archiving first."
        );

        const id = scenarioId();

        await mutate(
          "reset",

          {
            action: "archive_scenario",

            scenarioId: id,

            confirm: true
          }
        );

        clearCredentials();

        await loadScenarios(id);
      }
    );

    /* ======================================================
       INDIVIDUAL MEMBER PROFILE AND REFERRAL TREE
    ====================================================== */

    bind(
      "load-profile",

      async () => {
        const memberId =
          value("profile-member");

        assert(
          uuid.test(memberId),

          "Select a member."
        );

        const data = await api(
          "payments",

          {
            scenarioId: scenarioId(),

            memberId
          }
        );

        assert(
          data.profile?.simulated === true &&
          data.profile.member?.id ===
            "sim_" + memberId,

          "Invalid member profile."
        );

        json(
          n("profile"),
          data.profile
        );
      }
    );

    /* ======================================================
       DOWNLOAD JSON EVIDENCE
    ====================================================== */

    function download(filename, data) {
      const blob = new Blob(
        [
          JSON.stringify(data, null, 2)
        ],

        {
          type: "application/json"
        }
      );

      const url =
        URL.createObjectURL(blob);

      const link =
        document.createElement("a");

      link.href = url;

      link.download = filename;

      link.click();

      setTimeout(
        () => URL.revokeObjectURL(url),
        1000
      );
    }

    /* ======================================================
       EXPORT SCENARIO REPORT
    ====================================================== */

    bind(
      "export",

      async () => {
        const id = scenarioId();

        const data = await api(
          "history",

          {
            scenarioId: id
          }
        );

        assert(
          data.report?.scenarioId === id &&
          data.simulated === true &&
          data.report.realPaymentsExecuted === false,

          "Invalid scenario report."
        );

        download(
          "cardleo-scenario-" +
            id +
            ".json",

          data.report
        );
      }
    );

    /* ======================================================
       HISTORICAL MODEL RUNS
    ====================================================== */

    async function historyPage(
      append = false
    ) {
      const data = await api(
        "history",

        {
          limit: "25",

          ...(
            append && cursor
              ? {
                  after: cursor
                }
              : {}
          )
        }
      );

      assert(
        Array.isArray(data.rows),

        "Invalid test history."
      );

      if (!append) {
        h("rows").replaceChildren();
      }

      for (const item of data.rows) {
        const open = button(
          "View",

          run(
            async () => {
              const detail = await api(
                "history",

                {
                  runId: item.id
                }
              );

              selectedRun =
                detail.run;

              json(
                h("detail"),
                selectedRun
              );
            },

            true
          )
        );

        row(
          h("rows"),

          [
            String(item.id),

            String(item.status),

            String(item.createdAt),

            open
          ]
        );
      }

      cursor =
        data.pagination?.nextCursor ||
        null;
    }

    bind(
      "refresh",

      () => historyPage(),

      true
    );

    bind(
      "more",

      () => historyPage(true),

      true
    );

    /* ======================================================
       EXECUTE AND SAVE CUSTOM MODEL FIXTURE
    ====================================================== */

    bind(
      "run",

      async () => {
        assert(
          h("confirm").checked,

          "Confirm saving model evidence."
        );

        const fixture = JSON.parse(
          h("fixture").value
        );

        const { result } = await mutate(
          "history",

          {
            action: "run_model",

            confirm: true,

            fixture
          }
        );

        selectedRun =
          result.run;

        json(
          h("detail"),
          selectedRun
        );

        await historyPage();
      },

      true
    );

    /* ======================================================
       EXPORT SAVED MODEL EVIDENCE
    ====================================================== */

    bind(
      "export",

      async () => {
        assert(
          selectedRun,

          "Select a saved run."
        );

        download(
          "cardleo-model-" +
            selectedRun.id +
            ".json",

          selectedRun
        );
      },

      true
    );

    reset();

    return {
      enable,
      reset
    };
  }

  /* ========================================================
     MAIN FINANCIAL DIAGNOSTICS CONTROLLER
  ======================================================== */

  function boot() {
    if (
      window[OWNER] ||
      document.body?.dataset
        .financialTesterPageVersion !== "65" ||
      document.body?.dataset
        .financialTesterController !== "external"
    ) {
      return;
    }

    const nodes = Object.fromEntries(
      REQUIRED.map(id => [
        id,
        document.getElementById(id)
      ])
    );

    if (
      Object.values(nodes).some(
        node => !node
      )
    ) {
      return;
    }

    const testingCenter =
      createTestingCenter();

    let serial = 0;
    let controller = null;
    let busy = false;
    let suspended = false;
    let loadedToken = "";

    const write = (id, value) => {
      nodes[id].textContent = value;
    };

    function notice(
      message,
      error = false
    ) {
      write("message", message);

      nodes.message.className = error
        ? "notice error"
        : "notice";
    }

    function controls() {
      nodes.run.disabled =
        busy || suspended;

      nodes.run.textContent = busy
        ? "Running diagnostics…"
        : "Run diagnostics";

      nodes.results.setAttribute(
        "aria-busy",

        busy ? "true" : "false"
      );
    }

    /* ======================================================
       CLEAR DIAGNOSTIC DATA AND TESTING SESSION
    ====================================================== */

    function clear() {
      testingCenter?.reset();

      nodes.results.hidden = true;

      loadedToken = "";

      for (const id of [
        "source",
        "integration",
        "scenarios",
        "configuration",
        "confirmed",
        "decisions",
        "model-limitations"
      ]) {
        nodes[id].replaceChildren();
      }

      write(
        "model-pass-count",
        "—"
      );

      write(
        "model-fail-count",
        "—"
      );

      write(
        "checked-at",
        "No current diagnostic report."
      );

      write(
        "report-status",
        "Not reported"
      );

      write(
        "report-note",
        "No current report. Production readiness remains unverified."
      );

      write(
        "configuration-state",
        "Configuration settings not reported."
      );

      write(
        "snapshot",
        "No current source snapshot."
      );

      write(
        "model-policy",
        "No model assumptions reported."
      );
    }

    /* ======================================================
       RENDER PROGRAM RULES
    ====================================================== */

    function list(target, values) {
      const elements = values.map(
        value => {
          const li =
            document.createElement("li");

          li.textContent = value;

          return li;
        }
      );

      nodes[target].replaceChildren(
        ...elements
      );
    }

    /* ======================================================
       RENDER DIAGNOSTIC TABLE
    ====================================================== */

    function table(
      target,
      rows,
      title
    ) {
      const wrap =
        document.createElement("div");

      wrap.className = "scroll";

      wrap.setAttribute(
        "tabindex",
        "0"
      );

      wrap.setAttribute(
        "aria-label",

        title +
          ", scroll horizontally if needed"
      );

      const element =
        document.createElement("table");

      element.setAttribute(
        "aria-label",
        title
      );

      const thead =
        document.createElement("thead");

      const header =
        document.createElement("tr");

      for (const label of [
        "Check",
        "Result",
        "Scope",
        "Evidence / next action"
      ]) {
        const th =
          document.createElement("th");

        th.scope = "col";

        th.textContent = label;

        header.append(th);
      }

      thead.append(header);

      element.append(thead);

      const tbody =
        document.createElement("tbody");

      for (const row of rows) {
        const tr =
          document.createElement("tr");

        const evidence =
          row.evidence ||
          "Expected: " +
            String(row.expected) +
            ". Actual: " +
            String(row.actual) +
            ". Values use the units stated in the check title; monetary values are USD cents.";

        for (const [index, value] of [
          row.title,

          row.status,

          SCOPES[row.scope],

          evidence
        ].entries()) {
          const td =
            document.createElement("td");

          td.textContent = value;

          if (index === 1) {
            td.className =
              row.status;
          }

          if (
            index === 3 &&
            row.action
          ) {
            const small =
              document.createElement("small");

            small.textContent =
              row.action;

            td.append(small);
          }

          tr.append(td);
        }

        tbody.append(tr);
      }

      element.append(tbody);

      wrap.append(element);

      nodes[target].replaceChildren(
        wrap
      );
    }

    /* ======================================================
       RENDER FINANCIAL DIAGNOSTIC REPORT
    ====================================================== */

    function render(report) {
      table(
        "source",

        report.sourceReview.checks,

        "Source review findings"
      );

      table(
        "configuration",

        report.configuration.checks,

        "Stored financial configuration checks"
      );

      table(
        "integration",

        [
          ...report.stripeChecks,

          ...report.database,

          {
            id: "end-to-end",

            title:
              "End-to-end payment verification",

            ...report.endToEnd
          }
        ],

        "Test prices and database connectivity"
      );

      table(
        "scenarios",

        report.scenarios.checks,

        "Arithmetic and isolated financial model assertions"
      );

      const formattedDate =
        new Intl.DateTimeFormat(
          undefined,

          {
            dateStyle: "medium",

            timeStyle: "long"
          }

        ).format(
          new Date(report.generatedAt)
        );

      write(
        "checked-at",

        "Report received: " +
          formattedDate +
          ". Re-run after configuration or code changes."
      );

      write(
        "report-status",

        report.overallStatus === "REVIEW_REQUIRED"
          ? "Review required"
          : "Verification incomplete"
      );

      write(
        "report-note",
        report.note
      );

      write(
        "model-pass-count",

        String(
          report.scenarios.summary.passed
        )
      );

      write(
        "model-fail-count",

        String(
          report.scenarios.summary.failed
        )
      );

      const metricHelp =
        nodes["model-pass-count"]
          .parentElement
          ?.querySelector("small");

      if (metricHelp) {
        metricHelp.textContent =
          report.scenarios.summary.total +
          " arithmetic and model assertions reported";
      }

      const config =
        report.configuration;

      const flag = value =>
        value === true
          ? "Enabled"
          : value === false
            ? "Disabled"
            : "Unknown";

      const mode =
        config.expectedStripeLivemode === false
          ? "Test"
          : config.expectedStripeLivemode === true
            ? "Live"
            : "Unset";

      write(
        "configuration-state",

        config.available

          ? "Financial processing: " +
            flag(config.financialProcessingEnabled) +
            ". Payouts: " +
            flag(config.payoutsEnabled) +
            ". Database expected Stripe mode: " +
            mode +
            ". This page changed no settings."

          : "Configuration could not be verified. Financial processing and payout settings are unknown."
      );

      write(
        "snapshot",

        "Bundled source snapshot: " +
          report.sourceReview.sourceFingerprint +
          ". Freshness is unverified. Regenerate File 63 with File 62 after financial source changes."
      );

      const p =
        report.scenarios.policyAssumptions;

      write(
        "model-policy",

        "Test assumptions only — qualification: " +
          (p.qualification ?? "unresolved") +
          "; hold start: " +
          (p.holdStart ?? "unresolved") +
          "; pool split: " +
          (p.poolSplit ?? "unresolved") +
          "; pool anchor: " +
          (p.poolAnchor ?? "unresolved") +
          ". These do not approve live policy or resolve cross-state allocation."
      );

      const limitations =
        document.createElement("ul");

      limitations.className = "rules";

      for (
        const value of report.scenarios.limitations
      ) {
        const li =
          document.createElement("li");

        li.textContent = value;

        limitations.append(li);
      }

      nodes["model-limitations"]
        .replaceChildren(limitations);

      list(
        "confirmed",

        Object.values(
          report.confirmedOwnerRules
        )
      );

      list(
        "decisions",

        report.ownerDecisions.map(
          row => row.question
        )
      );

      nodes.results.hidden = false;
    }

    /* ======================================================
       INVALIDATE ADMIN SESSION
    ====================================================== */

    function invalidate(
      message,
      login = false
    ) {
      serial++;

      controller?.abort();

      controller = null;

      busy = false;

      clear();

      nodes.login.hidden = !login;

      controls();

      notice(message, login);
    }

    /* ======================================================
       EXECUTE FINANCIAL DIAGNOSTICS
    ====================================================== */

    async function load() {
      if (suspended) {
        return;
      }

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
          "Administrator sign-in required. Sign in with rewards-management and audit-log permissions.",
          true
        );

        return;
      }

      const current =
        new AbortController();

      controller = current;

      busy = true;

      controls();

      notice(
        "Running read-only diagnostics. No charges, payouts or evidence writes are being requested."
      );

      let timer;

      try {
        const operation = (async () => {
          const response = await fetch(
            ENDPOINT,

            {
              method: "GET",

              headers: {
                Authorization:
                  "Bearer " + token,

                Accept:
                  "application/json"
              },

              credentials: "omit",

              cache: "no-store",

              redirect: "error",

              signal: current.signal
            }
          );

          if (
            request !== serial ||
            suspended
          ) {
            return null;
          }

          if (
            [401, 403].includes(response.status)
          ) {
            throw new Error(
              "LOGIN_REQUIRED"
            );
          }

          if (response.status === 404) {
            throw new Error(
              "TESTER_DISABLED"
            );
          }

          if (response.status === 429) {
            throw new Error(
              "RATE_LIMITED"
            );
          }

          if (!response.ok) {
            throw new Error(
              "REQUEST_FAILED"
            );
          }

          if (
            !response.headers
              .get("content-type")
              ?.toLowerCase()
              .includes("application/json")
          ) {
            throw new Error(
              "INVALID_REPORT"
            );
          }

          const body =
            await response.text();

          if (body.length > MAX_RESPONSE) {
            throw new Error(
              "INVALID_REPORT"
            );
          }

          return validate(
            JSON.parse(body)
          );
        })();

        const report = await Promise.race([
          operation,

          new Promise((_, reject) => {
            timer = setTimeout(() => {
              current.abort();

              reject(
                new Error(
                  "REQUEST_TIMEOUT"
                )
              );

            }, TIMEOUT_MS);
          })
        ]);

        if (
          request !== serial ||
          suspended ||
          !report
        ) {
          return;
        }

        if (accessToken() !== token) {
          invalidate(
            "Administrator session changed. Sign in again before loading another report.",

            true
          );

          return;
        }

        render(report);

        loadedToken = token;

        testingCenter?.enable(
          report,
          token
        );

        notice(
          "Diagnostics completed. Review each check and its scope. Production readiness remains unverified; no real charges or payouts were executed."
        );

      } catch (error) {
        if (
          request !== serial ||
          suspended
        ) {
          return;
        }

        clear();

        const messages = {
          LOGIN_REQUIRED:
            "A verified administrator account with rewards-management and audit-log permissions is required. Sign in again.",

          TESTER_DISABLED:
            "The tester is disabled or unavailable on this deployment. Check its configuration before retrying.",

          RATE_LIMITED:
            "Too many diagnostic requests. Wait briefly, then run diagnostics again.",

          REQUEST_TIMEOUT:
            "Diagnostics timed out. Previous results were cleared. You can retry this read-only request.",

          INVALID_REPORT:
            "The diagnostic response could not be verified. Update the tester API and page together, then retry."
        };

        nodes.login.hidden =
          error.message !== "LOGIN_REQUIRED";

        notice(
          messages[error.message] ||
            "Diagnostics could not complete. Previous results were cleared. Check configuration and try again.",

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

    /* ======================================================
       SESSION LIFECYCLE
    ====================================================== */

    function checkSession() {
      if (
        loadedToken &&
        loadedToken !== accessToken()
      ) {
        invalidate(
          "Administrator session changed. Sign in again to load a fresh report.",

          true
        );
      }
    }

    window[OWNER] = Object.freeze({
      version: 66,

      mode: "external-66",

      reload: load
    });

    nodes.run.addEventListener(
      "click",
      load
    );

    window.addEventListener(
      "storage",

      event => {
        if (
          event.key === null ||
          event.key === "cardleo_admin_access_token"
        ) {
          if (busy) {
            invalidate(
              "Administrator session storage changed. Run diagnostics again after signing in.",

              true
            );

          } else {
            checkSession();
          }
        }
      }
    );

    window.addEventListener(
      "focus",
      checkSession
    );

    document.addEventListener(
      "visibilitychange",

      () => {
        if (!document.hidden) {
          checkSession();
        }
      }
    );

    window.addEventListener(
      "pagehide",

      () => {
        suspended = true;

        invalidate(
          "Diagnostic results cleared when leaving this page."
        );
      }
    );

    window.addEventListener(
      "pageshow",

      () => {
        suspended = false;

        controls();

        checkSession();
      }
    );

    clear();

    controls();

    notice(
      "Sign in through the administrator login, then run diagnostics. No checks have run on this page yet."
    );
  }

  /* ========================================================
     INITIALIZATION
  ======================================================== */

  if (
    document.readyState === "loading"
  ) {
    document.addEventListener(
      "DOMContentLoaded",

      boot,

      {
        once: true
      }
    );

  } else {
    boot();
  }

})();