/**
 * File 58 — assets/js/admin-reports.js
 *
 * Card Leo Rewards — read-only administrator reporting controller.
 *
 * Requires:
 * - File 47: api/admin/payouts.js
 * - File 48: api/admin/overview.js
 * - File 49: api/admin/members.js
 * - File 55: admin/reports.html
 *
 * File 55 already contains its controller inline.
 * Replacing this JavaScript file requires no HTML change.
 * This script stays passive while the inline controller owns the page.
 *
 * To choose this external controller:
 *
 * 1. Remove File 55's complete inline reports-controller script block.
 * 2. Keep data-admin-reports-version="55" on the body.
 * 3. Change data-admin-reports-controller="inline" to "external".
 * 4. Add:
 *    <script src="/assets/js/admin-reports.js" defer></script>
 *
 * Keep all File 55 element IDs.
 * Remove any older member auth guard from the administrator page.
 *
 * Uses administrator bearer authentication and protected GET requests only.
 * Global overview is independent of table filters and server pagination.
 * Today means the America/New_York signup day at the snapshot timestamp.
 * Current/all-history totals are not historical monthly statements.
 * Regular monthly estimates exclude lifetime founders.
 * Recorded rewards are never calculated from referral counts.
 * Pool balances retain signed values.
 * Unknown values never become zero.
 * CSV exports contain displayed rows with scope, source and environment.
 *
 * No payment, payout, account-status change or email is sent by this file.
 */

(function bootAdminReports() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootAdminReports,
      { once: true }
    );
    return;
  }

  if (window.CardLeoAdminReports) {
    return;
  }

  /*
   * File 55 owns its inline controller unless explicitly switched.
   * Never set the global boot guard while passive.
   * The inline controller needs that guard for its own initialization.
   */
  if (
    document.body?.dataset.adminReportsVersion !== "55" ||
    document.body.dataset.adminReportsController !== "external"
  ) {
    return;
  }

  const ids = [
    "statusBanner",
    "logoutButton",
    "refreshButton",
    "exportButton",
    "applyFiltersButton",
    "searchInput",
    "reportType",
    "statusFilter",
    "limitFilter",
    "reportStatusBadge",
    "dailySignups",
    "paidMembers",
    "deniedMembers",
    "monthlyRewards",
    "totalSignups",
    "activePaidMembers",
    "paymentPending",
    "approvedReferrals",
    "pendingReferrals",
    "totalRewardEstimate",
    "reportsTableBody",
    "cardSubtitle",
    "cardStatus",
    "cardRange",
    "reportScope",
    "pageLabel",
    "previousPage",
    "nextPage",
    ...Array.from({ length: 7 }, (_, index) => `column${index}`)
  ];

  const el = Object.fromEntries(
    ids.map(id => [id, document.getElementById(id)])
  );

  if (Object.values(el).some(value => !value)) {
    return;
  }

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const KEYS = [
    "cardleo_admin_access_token",
    "cardleo_admin_refresh_token",
    "cardleo_admin_expires_at",
    "cardleo_admin_profile"
  ];

  const STATES = (
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD " +
    "MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC " +
    "SD TN TX UT VT VA WA WV WI WY"
  ).split(" ");

  const options = {
    monthly: ["known", "unavailable", "review"],
    daily: ["known", "unavailable", "review"],
    billing: ["known", "unavailable", "review"],
    founders: ["known", "unavailable", "review"],
    pool: ["known", "unavailable", "review"],

    signups: [
      "active",
      "pending",
      "suspended",
      "paused",
      "cancelled",
      "review_required"
    ],

    rewards: [
      "held",
      "available",
      "reserved",
      "processing",
      "paid",
      "reversed"
    ],

    payouts: [
      "queued",
      "processing",
      "settled",
      "failed",
      "unknown"
    ]
  };

  let snapshot = null;
  let pageData = null;
  let table = [];
  let headers = [];
  let scope = "";
  let loadedToken = null;
  let loadedType = null;
  let busy = false;
  let leaving = false;
  let serial = 0;
  let controller = null;
  let page = 1;
  let cursors = [null];

  const text = value =>
    typeof value === "string" ? value : "";

  const integer = (value, signed = false) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    (signed || value >= 0);

  const nullable = (value, signed = false) =>
    value === null || integer(value, signed);

  const label = value =>
    text(value)
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, character => character.toUpperCase());

  const count = value =>
    value == null
      ? "—"
      : new Intl.NumberFormat("en-US").format(value);

  const money = value =>
    value == null
      ? "—"
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: "USD"
        }).format(value / 100);

  const isDate = value =>
    typeof value === "string" &&
    Number.isFinite(Date.parse(value));

  const date = value =>
    isDate(value)
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          dateStyle: "medium",
          timeStyle: "short"
        }).format(new Date(value)) + " ET"
      : "Not recorded";

  const node = (tag, value, className) => {
    const element = document.createElement(tag);

    if (value != null) {
      element.textContent = String(value);
    }

    if (className) {
      element.className = className;
    }

    return element;
  };

  function token() {
    for (const name of ["sessionStorage", "localStorage"]) {
      try {
        const value = window[name].getItem(KEYS[0]);

        if (
          typeof value === "string" &&
          value.trim() &&
          value.length <= 10000
        ) {
          return value.trim();
        }
      } catch {}
    }

    return "";
  }

  function notice(message, type = "") {
    el.statusBanner.textContent = message;

    el.statusBanner.className =
      "status-banner" +
      (message ? " show" : "") +
      (type ? ` ${type}` : "");
  }

  function controls() {
    for (const id of [
      "refreshButton",
      "applyFiltersButton",
      "reportType",
      "statusFilter",
      "limitFilter"
    ]) {
      el[id].disabled = busy || leaving;
    }

    el.logoutButton.disabled = leaving;

    el.exportButton.disabled =
      busy ||
      !snapshot ||
      !table.length ||
      leaving;

    const paged =
      loadedType === "signups" ||
      loadedType === "rewards" ||
      loadedType === "payouts";

    el.limitFilter.disabled =
      busy ||
      leaving ||
      !["signups", "rewards", "payouts"].includes(
        el.reportType.value
      );

    el.previousPage.disabled =
      busy ||
      !paged ||
      (
        loadedType === "signups"
          ? page <= 1
          : cursors.length < 2
      );

    el.nextPage.disabled =
      busy ||
      !paged ||
      !(
        loadedType === "signups"
          ? pageData?.pagination.hasNextPage
          : pageData?.pagination.hasMore
      );

    el.reportsTableBody.setAttribute(
      "aria-busy",
      String(busy)
    );
  }

  function empty(message) {
    const row = node("tr");
    const cell = node("td");

    cell.colSpan = 7;
    cell.append(node("div", message, "empty-box"));
    row.append(cell);

    el.reportsTableBody.replaceChildren(row);
  }

  function clear() {
    snapshot = null;
    pageData = null;
    table = [];
    headers = [];
    loadedToken = null;
    loadedType = null;
    scope = "";

    for (const id of [
      "dailySignups",
      "paidMembers",
      "deniedMembers",
      "monthlyRewards",
      "totalSignups",
      "activePaidMembers",
      "paymentPending",
      "approvedReferrals",
      "pendingReferrals",
      "totalRewardEstimate"
    ]) {
      el[id].textContent = "—";
    }

    empty("No verified report data loaded.");

    el.reportStatusBadge.textContent = "Not verified";
    el.reportStatusBadge.className = "status-pill pending";
    el.cardStatus.textContent = "Not verified";
    el.cardSubtitle.textContent = "Current totals unavailable";
    el.cardRange.textContent = "Current snapshot";
    el.reportScope.textContent = "No verified report loaded.";
    el.pageLabel.textContent = "No page loaded.";
  }

  function statusOptions() {
    el.statusFilter.replaceChildren(
      new Option("All statuses", ""),
      ...options[el.reportType.value].map(
        value => new Option(label(value), value)
      )
    );

    el.statusFilter.value = "";
  }

  function overview(body) {
    const data = body?.data;

    if (
      body?.ok !== true ||
      body.success !== true ||
      !data ||
      data.authenticated !== true ||
      data.ledgerSource !== "clr" ||
      data.healthScope !==
        "database_read_availability_not_production_readiness" ||
      !UUID.test(data.admin?.id || "") ||
      ![
        "canManageMembers",
        "canManageRewards",
        "canViewAuditLogs"
      ].every(key => data.admin[key] === true) ||
      typeof data.partial !== "boolean" ||
      !isDate(data.fetchedAt) ||
      data.providerCashBalanceVerified !== false ||
      data.independentReads !== true
    ) {
      throw Error(
        "The global report response could not be verified."
      );
    }

    const summary = data.summary;

    if (
      !summary ||
      !integer(summary.totalMembers) ||
      ![
        summary.activePaidMembers,
        summary.activeRegularMembers,
        summary.activeLifetimeFounders,
        summary.pendingPayments
      ].every(value => nullable(value)) ||
      !data.members ||
      !data.signups ||
      !integer(data.signups.today) ||
      data.signups.today > summary.totalMembers ||
      data.signups.total !== summary.totalMembers ||
      data.signups.timeZone !== "America/New_York"
    ) {
      throw Error(
        "Global member counts could not be verified."
      );
    }

    if (
      summary.activePaidMembers !== null &&
      (
        summary.activeRegularMembers === null ||
        summary.activeLifetimeFounders === null ||
        summary.activePaidMembers !==
          summary.activeRegularMembers +
          summary.activeLifetimeFounders ||
        summary.activePaidMembers > summary.totalMembers
      )
    ) {
      throw Error(
        "Founder and regular-member totals do not reconcile."
      );
    }

    for (const key of [
      "allowance",
      "payouts",
      "payments",
      "founders",
      "growthPool",
      "referrals"
    ]) {
      if (
        !data[key] ||
        typeof data[key].available !== "boolean"
      ) {
        throw Error(
          "A report section could not be verified."
        );
      }
    }

    for (const value of [
      data.allowance.availableCents,
      data.allowance.pendingCents,
      data.payouts.settledCents,
      data.referrals.recordedRewardCents,
      data.referrals.direct,
      data.referrals.pending
    ]) {
      if (!nullable(value)) {
        throw Error(
          "A report amount or count could not be verified."
        );
      }
    }

    const configuration = data.financialConfiguration;

    const configured =
      configuration &&
      typeof configuration.expectedStripeLivemode === "boolean";

    if (
      (
        data.allowance.available ||
        data.payouts.available ||
        data.payments.available ||
        data.growthPool.available
      ) &&
      !configured
    ) {
      throw Error(
        "The financial reporting environment could not be verified."
      );
    }

    if (
      data.revenue?.estimatedMonthlyMembershipCents != null &&
      (
        !integer(
          data.revenue.estimatedMonthlyMembershipCents
        ) ||
        summary.activeRegularMembers === null ||
        data.revenue.estimatedMonthlyMembershipCents !==
          summary.activeRegularMembers * 2000 ||
        data.revenue.source !==
          "active_regular_member_estimate_excluding_lifetime_founders"
      )
    ) {
      throw Error(
        "The recurring estimate does not exclude founder membership fees."
      );
    }

    if (data.payments.available) {
      const payments = data.payments;

      if (
        payments.ledgerSource !== "clr_payments" ||
        payments.currency !== "USD" ||
        ![
          payments.collectedCents,
          payments.refundedCents,
          payments.recordedNetCents
        ].every(value => integer(value)) ||
        payments.collectedCents - payments.refundedCents !==
          payments.recordedNetCents
      ) {
        throw Error(
          "Recorded payment totals could not be verified."
        );
      }

      for (const kind of [
        "enrollment",
        "monthly",
        "arrears",
        "founder"
      ]) {
        const category = payments.kinds?.[kind];

        if (
          !category ||
          ![
            category.count,
            category.collectedCents,
            category.refundedCents
          ].every(value => integer(value))
        ) {
          throw Error(
            "Payment categories could not be verified."
          );
        }
      }
    }

    if (data.founders.available) {
      const founders = data.founders;

      if (
        founders.maximumPerState !== 100 ||
        founders.maximumSeats !== 5000 ||
        ![
          founders.paidSeats,
          founders.reservedSeats,
          founders.availableSpots
        ].every(value => integer(value)) ||
        founders.paidSeats +
          founders.reservedSeats +
          founders.availableSpots !== 5000 ||
        !Array.isArray(founders.states) ||
        founders.states.length !== 50
      ) {
        throw Error(
          "Founder capacity could not be verified."
        );
      }

      const seen = new Set();

      let paid = 0;
      let reserved = 0;
      let available = 0;

      for (const state of founders.states) {
        if (
          !STATES.includes(state.stateCode) ||
          seen.has(state.stateCode) ||
          state.maximumFounders !== 100 ||
          ![
            state.paidSeats,
            state.reservedSeats,
            state.availableSpots
          ].every(value => integer(value)) ||
          state.paidSeats +
            state.reservedSeats +
            state.availableSpots !== 100
        ) {
          throw Error(
            "State founder capacity could not be verified."
          );
        }

        seen.add(state.stateCode);

        paid += state.paidSeats;
        reserved += state.reservedSeats;
        available += state.availableSpots;
      }

      if (
        paid !== founders.paidSeats ||
        reserved !== founders.reservedSeats ||
        available !== founders.availableSpots
      ) {
        throw Error(
          "Founder state totals do not reconcile."
        );
      }
    }

    if (data.growthPool.available) {
      const pool = data.growthPool;

      if (
        pool.ledgerSource !== "clr" ||
        pool.sharedPoolCount !== 1 ||
        pool.payoutIntervalMonths !== 3 ||
        ![
          pool.balanceCents,
          pool.uncommittedCents
        ].every(value => integer(value, true)) ||
        ![
          pool.ledger?.totalCents,
          pool.allocatedFounderSharesCents,
          pool.settledFounderPayoutsCents,
          pool.contributionCount,
          pool.totalMembersContributed
        ].every(value => integer(value))
      ) {
        throw Error(
          "The shared pool totals could not be verified."
        );
      }
    }

    return data;
  }

  function memberPage(body, expected) {
    const data = body?.data;
    const pagination = data?.pagination;

    if (
      body?.ok !== true ||
      body.success !== true ||
      data?.authenticated !== true ||
      data.readOnly !== true ||
      data.ledgerSource !== "clr" ||
      !UUID.test(data.admin?.id || "") ||
      ![
        "canManageMembers",
        "canManageRewards",
        "canViewAuditLogs"
      ].every(
        key => data.admin.permissions?.[key] === true
      ) ||
      !pagination ||
      Object.entries(expected).some(
        ([key, value]) => data.filters?.[key] !== value
      ) ||
      ![
        pagination.page,
        pagination.limit,
        pagination.total,
        pagination.totalPages
      ].every(value => integer(value)) ||
      pagination.page !== expected.page ||
      pagination.limit !== expected.limit ||
      pagination.totalPages !==
        Math.max(
          1,
          Math.ceil(pagination.total / pagination.limit)
        ) ||
      pagination.hasNextPage !==
        (pagination.page < pagination.totalPages) ||
      pagination.hasPreviousPage !==
        (pagination.page > 1) ||
      !Array.isArray(data.members) ||
      data.members.length > pagination.limit ||
      data.total !== pagination.total ||
      data.count !== data.members.length
    ) {
      throw Error(
        "The member report page could not be verified."
      );
    }

    const seen = new Set();

    for (const member of data.members) {
      if (
        !UUID.test(member.id || "") ||
        seen.has(member.id) ||
        ![
          "regular",
          "founder",
          "unknown"
        ].includes(member.membershipType) ||
        ![true, false, null].includes(member.active) ||
        ![true, false, null].includes(
          member.isLifetimeFounder
        ) ||
        typeof member.membershipVerified !== "boolean" ||
        !nullable(member.rewards?.totalEarnedCents)
      ) {
        throw Error(
          "A member report record could not be verified."
        );
      }

      seen.add(member.id);

      if (
        member.isLifetimeFounder === true &&
        (
          member.membershipType !== "founder" ||
          member.monthlyFeeAmount !== 0 ||
          member.activationFeeAmount !== 0 ||
          member.billingDay !== null ||
          member.paymentRequired !== false ||
          !STATES.includes(member.founderState) ||
          !integer(member.founderSeatNumber) ||
          member.founderSeatNumber < 1 ||
          member.founderSeatNumber > 100
        )
      ) {
        throw Error(
          "Founder terms could not be verified."
        );
      }
    }

    return data;
  }

  function ledgerPage(data, expected) {
    if (
      data?.ok !== true ||
      data.success !== true ||
      data.readOnly !== true ||
      data.ledgerSource !== "clr" ||
      data.providerSettlementVerifiedByThisRead !== false ||
      Object.entries(expected).some(
        ([key, value]) => data.filters?.[key] !== value
      ) ||
      !Array.isArray(data.rows) ||
      data.rows.length > expected.limit ||
      data.pagination?.limit !== expected.limit ||
      typeof data.pagination.hasMore !== "boolean" ||
      (
        data.pagination.hasMore
          ? (
              data.rows.length !== expected.limit ||
              data.pagination.nextCursor !==
                data.rows.at(-1)?.id
            )
          : data.pagination.nextCursor !== null
      )
    ) {
      throw Error(
        "The ledger report page could not be verified."
      );
    }

    let previous = expected.after;

    for (const row of data.rows) {
      const allowedStatuses =
        options[
          expected.view === "awards"
            ? "rewards"
            : "payouts"
        ];

      if (
        !UUID.test(row.id || "") ||
        !UUID.test(row.memberId || "") ||
        (previous && row.id <= previous) ||
        !allowedStatuses.includes(row.status) ||
        row.currency !== "USD" ||
        !integer(row.amountCents) ||
        row.amountCents < 1 ||
        (
          expected.status &&
          row.status !== expected.status
        ) ||
        row.providerSettlementVerifiedByThisRead !== false ||
        !isDate(row.createdAt)
      ) {
        throw Error(
          "A ledger report record could not be verified."
        );
      }

      previous = row.id;

      if (expected.view === "items") {
        if (
          !UUID.test(row.batchId || "") ||
          !UUID.test(row.awardId || "") ||
          row.settlementRecorded !==
            (row.status === "settled") ||
          (
            row.status === "settled" &&
            !isDate(row.settledAt)
          )
        ) {
          throw Error(
            "Payout settlement records could not be verified."
          );
        }
      } else {
        const expectedAmounts = {
          direct: 700,
          second_level: 100,
          bonus: 10000
        };

        if (
          ![
            "direct",
            "second_level",
            "bonus",
            "founder_pool"
          ].includes(row.awardKind) ||
          (
            expectedAmounts[row.awardKind] &&
            row.amountCents !== expectedAmounts[row.awardKind]
          ) ||
          (
            row.awardKind === "founder_pool" &&
            !UUID.test(row.poolPeriodId || "")
          ) ||
          row.payoutEligibilityVerified !== false
        ) {
          throw Error(
            "Recorded reward amounts could not be verified."
          );
        }
      }
    }

    return data;
  }

  function fillSummary() {
    const data = snapshot;
    const summary = data.summary;

    const summaryFields = {
      dailySignups: data.signups.today,
      paidMembers: summary.activePaidMembers,
      deniedMembers: summary.activeLifetimeFounders,
      totalSignups: summary.totalMembers,
      activePaidMembers: summary.activePaidMembers,
      paymentPending: summary.pendingPayments,
      approvedReferrals: data.referrals.available
        ? data.referrals.direct
        : null,
      pendingReferrals: data.referrals.pending
    };

    for (const [id, value] of Object.entries(summaryFields)) {
      el[id].textContent = count(value);
    }

    el.monthlyRewards.textContent = money(
      data.payouts.available
        ? data.payouts.settledCents
        : null
    );

    el.totalRewardEstimate.textContent = money(
      data.referrals.recordedRewardCents
    );

    el.cardSubtitle.textContent =
      `${count(summary.totalMembers)} registered accounts · ` +
      `${count(summary.activeLifetimeFounders)} active lifetime founders`;

    el.cardRange.textContent = date(data.fetchedAt);

    const mode =
      data.financialConfiguration?.expectedStripeLivemode === true
        ? "LIVE"
        : data.financialConfiguration?.expectedStripeLivemode === false
          ? "TEST"
          : "UNCONFIGURED";

    el.cardStatus.textContent =
      mode +
      " · " +
      (data.partial ? "Review required" : "Snapshot loaded");

    el.reportStatusBadge.textContent =
      data.partial ? "Partial snapshot" : "Snapshot loaded";

    el.reportStatusBadge.className =
      "status-pill" + (data.partial ? " pending" : "");
  }

  function metricRows(type) {
    const data = snapshot;
    const summary = data.summary;
    const output = [];

    const add = (
      name,
      value,
      unit,
      basis,
      review = false
    ) => {
      output.push({
        status:
          value == null
            ? "unavailable"
            : review
              ? "review"
              : "known",

        cells: [
          name,

          value == null
            ? "Not verified"
            : unit === "USD"
              ? money(value)
              : count(value),

          unit,

          value == null
            ? "Unavailable"
            : review
              ? "Review required"
              : "Recorded / stated basis",

          basis,
          date(data.fetchedAt),
          "/api/admin/overview"
        ]
      });
    };

    if (type === "daily") {
      add(
        "New signup records today",
        data.signups.today,
        "records",
        "America/New_York calendar day at snapshot time; not paid conversions"
      );

      add(
        "Total signup records",
        summary.totalMembers,
        "records",
        "All recorded accounts as of snapshot; not today only"
      );
    }

    if (type === "monthly") {
      add(
        "Registered accounts",
        summary.totalMembers,
        "accounts",
        "All signup records"
      );

      add(
        "Benefits-active regular members",
        summary.activeRegularMembers,
        "members",
        "Central entitlement; excludes founders"
      );

      add(
        "Active lifetime founders",
        summary.activeLifetimeFounders,
        "members",
        "Verified lifetime entitlement"
      );

      add(
        "Regular monthly fee estimate",
        data.revenue?.estimatedMonthlyMembershipCents ?? null,
        "USD",
        "Active regular members × $20; estimate, not collections"
      );

      add(
        "Recorded settled payouts",
        data.payouts.available
          ? data.payouts.settledCents
          : null,
        "USD",
        "All recorded payout history; not a monthly total",
        data.payouts.requiresReview
      );

      add(
        "Held rewards",
        data.allowance.available
          ? data.allowance.pendingCents
          : null,
        "USD",
        "Ledger held awards; not available card funds",
        data.allowance.requiresReview
      );

      add(
        "Available rewards",
        data.allowance.available
          ? data.allowance.availableCents
          : null,
        "USD",
        "Ledger available awards; server payout gates still apply",
        data.allowance.requiresReview
      );

      add(
        "Recorded referral earnings",
        data.referrals.recordedRewardCents,
        "USD",
        "Nonreversed direct / second-level awards, including held"
      );
    }

    if (type === "billing") {
      const payments = data.payments;

      for (const [name, key] of [
        ["Collected", "collectedCents"],
        ["Refunded", "refundedCents"],
        ["Net after recorded refunds", "recordedNetCents"]
      ]) {
        add(
          name,
          payments.available ? payments[key] : null,
          "USD",
          "All CLR payment history; not bank settlement",
          payments.requiresReview
        );
      }

      for (const kind of [
        "enrollment",
        "monthly",
        "arrears",
        "founder"
      ]) {
        const category = payments.available
          ? payments.kinds[kind]
          : null;

        add(
          `${label(kind)} payment records`,
          category?.count ?? null,
          "records",
          "Includes all stored payment statuses; not a paid-member count"
        );

        add(
          `${label(kind)} recorded collections`,
          category?.collectedCents ?? null,
          "USD",
          "All history; gross recorded collections before refunds",
          payments.requiresReview
        );
      }
    }

    if (type === "founders") {
      const founders = data.founders;

      add(
        "Active lifetime founders",
        summary.activeLifetimeFounders,
        "members",
        "Verified entitlement; distinct from occupied paid seats"
      );

      add(
        "Paid founder seats",
        founders.available
          ? founders.paidSeats
          : null,
        "seats",
        "Occupied paid reservations; not calculated revenue"
      );

      add(
        "Reserved founder seats",
        founders.available
          ? founders.reservedSeats
          : null,
        "seats",
        "Occupied reservations; no automatic expiry release"
      );

      add(
        "Available founder seats",
        founders.available
          ? founders.availableSpots
          : null,
        "seats",
        "50 states × 100 capacity minus occupied reservations"
      );

      if (founders.available) {
        for (const state of founders.states) {
          add(
            `${state.stateCode} paid founder seats`,
            state.paidSeats,
            "seats",
            `${state.reservedSeats} reserved · ` +
            `${state.availableSpots} available · 100 maximum`
          );
        }
      }
    }

    if (type === "pool") {
      const pool = data.growthPool;

      for (const [name, key] of [
        ["Recorded pool balance", "balanceCents"],
        ["Uncommitted pool funds", "uncommittedCents"],
        ["Allocated founder shares", "allocatedFounderSharesCents"],
        ["Recorded settled founder payouts", "settledFounderPayoutsCents"]
      ]) {
        add(
          name,
          pool.available ? pool[key] : null,
          "USD",
          "One shared pool; 3-month payout interval; not verified provider cash",
          pool.reconciliation?.requiresReview
        );
      }

      add(
        "Recorded monthly contributions",
        pool.available
          ? pool.ledger.totalCents
          : null,
        "USD",
        "$2 per verified $20 monthly payment period; enrollment/founder fees excluded"
      );

      add(
        "Contribution records",
        pool.available
          ? pool.contributionCount
          : null,
        "periods",
        "Paid monthly allocation periods"
      );

      add(
        "Distinct contributing members",
        pool.available
          ? pool.totalMembersContributed
          : null,
        "members",
        "Unique monthly-paying members, not founder recipients"
      );
    }

    return output;
  }

  function buildTable() {
    const type = loadedType;

    if (type === "signups") {
      headers = [
        "Joined (ET)",
        "Member",
        "Email",
        "Membership / benefits",
        "Payment status",
        "Recorded earnings USD incl. held",
        "Member ID"
      ];

      scope =
        "Current member-directory server page. " +
        "Search and membership-status filters run across the directory. " +
        "Global summary uses a separate overview read.";

      return pageData.members.map(member => ({
        status: member.membershipStatus,

        cells: [
          date(member.createdAt),
          text(member.fullName) || "Card Leo Member",
          text(member.email) || "Not provided",

          `${
            member.isLifetimeFounder
              ? `Lifetime founder · ${member.founderState} seat ${member.founderSeatNumber}`
              : label(member.membershipType)
          } · ${
            member.active === true
              ? "Benefits active"
              : member.active === false
                ? "Benefits inactive"
                : "Benefits not verified"
          }`,

          label(member.paymentStatus) || "Not verified",
          money(member.rewards.totalEarnedCents),
          member.id
        ]
      }));
    }

    if (type === "rewards" || type === "payouts") {
      headers = [
        "Created (ET)",
        "Member ID",
        type === "rewards" ? "Award kind" : "Batch ID",
        "Ledger status",
        "Recorded amount USD",
        "Hold release (ET)",
        "Record ID"
      ];

      scope =
        `Current ${type === "rewards" ? "reward-award" : "payout-item"} server page, ` +
        "all recorded dates. Search filters this page only. " +
        "Status filters run on the server. " +
        "This list does not verify payout eligibility or provider settlement.";

      return pageData.rows.map(row => ({
        status: row.status,

        cells: [
          date(row.createdAt),
          row.memberId,

          type === "rewards"
            ? label(row.awardKind)
            : row.batchId,

          label(row.status),
          money(row.amountCents),
          date(row.holdReleaseAt),
          row.id
        ]
      }));
    }

    headers = [
      "Metric",
      "Value",
      "Unit",
      "Status",
      "Basis",
      "As of (ET)",
      "Source"
    ];

    scope =
      type === "daily"
        ? (
            "Today’s signup snapshot uses the America/New_York calendar day. " +
            "Other metrics explicitly state their scope. " +
            "No historical date-range report is claimed."
          )
        : (
            "Current global snapshot and all-history recorded totals. " +
            "Search/status filters affect these metric rows only. " +
            "This is not a historical monthly statement or provider reconciliation."
          );

    return metricRows(type);
  }

  function renderTable() {
    if (!snapshot || loadedToken !== token()) {
      return;
    }

    let rows = buildTable();

    if (loadedType !== "signups") {
      const term =
        el.searchInput.value.trim().toLowerCase();

      const status = el.statusFilter.value;

      rows = rows.filter(row =>
        (
          !term ||
          row.cells.some(cell =>
            String(cell).toLowerCase().includes(term)
          )
        ) &&
        (!status || row.status === status)
      );
    }

    table = rows;

    for (let index = 0; index < 7; index += 1) {
      el[`column${index}`].textContent = headers[index];
    }

    if (rows.length) {
      el.reportsTableBody.replaceChildren(
        ...rows.map(row => {
          const tr = node("tr");

          tr.append(
            ...row.cells.map(cell => node("td", cell))
          );

          return tr;
        })
      );
    } else {
      empty("No displayed rows match these filters.");
    }

    el.reportScope.textContent = scope;

    el.pageLabel.textContent =
      loadedType === "signups"
        ? (
            `Server page ${pageData.pagination.page} of ` +
            `${pageData.pagination.totalPages} · ` +
            `${count(pageData.total)} matching members · ` +
            "CSV: this displayed page only"
          )
        : ["rewards", "payouts"].includes(loadedType)
          ? (
              `Server page ${cursors.length} · ` +
              `${rows.length} displayed rows · ` +
              `More server pages: ${pageData.pagination.hasMore ? "yes" : "no"} · ` +
              "No global row total supplied"
            )
          : (
              `${rows.length} displayed metric rows · ` +
              "CSV includes only these rows"
            );

    controls();
  }

  async function load(reset = false) {
    if (leaving) return;

    if (reset) {
      page = 1;
      cursors = [null];
    }

    const turn = ++serial;

    controller?.abort();
    controller = new AbortController();

    const activeController = controller;

    busy = true;

    clear();
    controls();

    notice(
      "Verifying administrator access and loading recorded report data…"
    );

    let timer;

    try {
      const accessToken = token();

      if (!accessToken) {
        notice(
          "Sign in with an administrator account to view reports.",
          "error"
        );

        const link = node("a", " Open admin sign-in");
        link.href = "/admin/index.html";

        el.statusBanner.append(link);
        return;
      }

      const type = el.reportType.value;
      const status = el.statusFilter.value;

      const search =
        el.searchInput.value.trim().toLowerCase();

      const limit = Number(el.limitFilter.value);

      if (
        !options[type] ||
        (status && !options[type].includes(status)) ||
        ![25, 50].includes(limit) ||
        search.length > 200
      ) {
        throw Error("Use supported report filters.");
      }

      async function get(url) {
        const response = await fetch(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json"
          },
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          signal: activeController.signal
        });

        if (response.status === 401) {
          throw Error(
            "Administrator sign-in is required. Use /admin/index.html."
          );
        }

        if (response.status === 403) {
          throw Error(
            "Member management, rewards management and audit permissions are required."
          );
        }

        if (response.status === 429) {
          throw Error(
            "Too many requests. Wait before refreshing."
          );
        }

        if (!response.ok) {
          throw Error(
            "Report records are unavailable. Refresh to try again."
          );
        }

        return response.json();
      }

      timer = setTimeout(
        () => activeController.abort(),
        45000
      );

      const data = overview(
        await get("/api/admin/overview")
      );

      if (turn !== serial || leaving) return;

      let detail = null;

      if (type === "signups") {
        const expected = {
          search,
          status: status || "all",
          page,
          limit
        };

        const parameters = new URLSearchParams(
          Object.entries(expected).map(
            ([key, value]) => [key, String(value)]
          )
        );

        detail = memberPage(
          await get(`/api/admin/members?${parameters}`),
          expected
        );
      }

      if (type === "rewards" || type === "payouts") {
        const expected = {
          view: type === "rewards" ? "awards" : "items",
          status: status || null,
          limit,
          after: cursors.at(-1)
        };

        const parameters = new URLSearchParams();

        for (const [key, value] of Object.entries(expected)) {
          if (value !== null) {
            parameters.set(key, String(value));
          }
        }

        detail = ledgerPage(
          await get(`/api/admin/payouts?${parameters}`),
          expected
        );
      }

      if (turn !== serial || leaving) return;

      if (accessToken !== token()) {
        throw Error(
          "The administrator session changed. Sign in and refresh."
        );
      }

      snapshot = data;
      pageData = detail;
      loadedToken = accessToken;
      loadedType = type;

      fillSummary();
      renderTable();

      const review =
        data.partial ||
        detail?.partial ||
        detail?.requiresReview;

      notice(
        review
          ? (
              "Report loaded with sections requiring review. " +
              "Unknown amounts are —; exports contain displayed rows only."
            )
          : (
              "Recorded report loaded. Global totals, estimates and " +
              "page-specific records are labeled separately."
            ),
        review ? "warning" : "success"
      );
    } catch (error) {
      if (turn !== serial || leaving) return;

      clear();

      notice(
        error.name === "AbortError"
          ? "The report request timed out. Refresh to try again."
          : error.message ||
            "Report data could not be verified.",
        "error"
      );
    } finally {
      clearTimeout(timer);

      if (turn === serial) {
        busy = false;
        controls();
      }
    }
  }

  function csvCell(value) {
    let cell = String(value ?? "Not verified");

    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(cell)) {
      cell = "'" + cell;
    }

    return '"' + cell.replaceAll('"', '""') + '"';
  }

  function exportCsv() {
    if (
      busy ||
      !snapshot ||
      !table.length ||
      loadedToken !== token()
    ) {
      return;
    }

    const configuration =
      snapshot.financialConfiguration;

    const mode =
      configuration?.expectedStripeLivemode === true
        ? "LIVE"
        : configuration?.expectedStripeLivemode === false
          ? "TEST"
          : "UNCONFIGURED";

    const lines = [
      ["Card Leo report", loadedType],
      ["Scope", scope],
      ["Snapshot UTC", snapshot.fetchedAt],
      ["Environment", mode],
      [
        "Read consistency",
        "Independent reads; not a locked accounting snapshot"
      ],
      ["Provider cash verified", "false"],
      ["Export scope", "Displayed rows only"],
      [],
      headers,
      ...table.map(row => row.cells)
    ];

    const blob = new Blob(
      [
        lines
          .map(row => row.map(csvCell).join(","))
          .join("\r\n")
      ],
      {
        type: "text/csv;charset=utf-8"
      }
    );

    const url = URL.createObjectURL(blob);
    const link = node("a");

    link.href = url;
    link.download =
      `cardleo-${loadedType}-displayed-rows.csv`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(
      () => URL.revokeObjectURL(url),
      1000
    );

    notice(
      `${table.length} displayed rows exported. ` +
      "This is not an export of all members, all ledger pages, " +
      "or a historical monthly statement.",
      "success"
    );
  }

  function logout() {
    if (leaving) return;

    leaving = true;
    serial += 1;

    controller?.abort();

    clear();
    controls();

    let failed = false;

    for (const name of ["sessionStorage", "localStorage"]) {
      try {
        for (const key of KEYS) {
          window[name].removeItem(key);
        }

        if (
          KEYS.some(
            key => window[name].getItem(key) !== null
          )
        ) {
          failed = true;
        }
      } catch {
        failed = true;
      }
    }

    if (failed) {
      leaving = false;
      controls();

      notice(
        "The browser could not clear all saved admin-session values. " +
        "Clear site storage before leaving a shared device.",
        "error"
      );

      return;
    }

    window.location.assign("/admin/index.html");
  }

  el.refreshButton.addEventListener(
    "click",
    () => load()
  );

  el.applyFiltersButton.addEventListener(
    "click",
    () => load(true)
  );

  el.reportType.addEventListener("change", () => {
    statusOptions();
    load(true);
  });

  el.statusFilter.addEventListener(
    "change",
    () => load(true)
  );

  el.limitFilter.addEventListener(
    "change",
    () => load(true)
  );

  el.searchInput.addEventListener("input", () => {
    if (!busy && loadedType !== "signups") {
      renderTable();
    }
  });

  el.searchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      load(true);
    }
  });

  el.exportButton.addEventListener(
    "click",
    exportCsv
  );

  el.logoutButton.addEventListener(
    "click",
    logout
  );

  el.previousPage.addEventListener("click", () => {
    if (busy || !snapshot) return;

    if (loadedType === "signups") {
      if (page <= 1) return;
      page -= 1;
    } else {
      if (cursors.length < 2) return;
      cursors.pop();
    }

    load();
  });

  el.nextPage.addEventListener("click", () => {
    if (busy || !snapshot) return;

    if (loadedType === "signups") {
      if (!pageData.pagination.hasNextPage) return;
      page += 1;
    } else {
      if (!pageData?.pagination.hasMore) return;
      cursors.push(pageData.pagination.nextCursor);
    }

    load();
  });

  window.addEventListener("pagehide", () => {
    serial += 1;

    controller?.abort();

    clear();
    controls();
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      busy = false;
      leaving = false;

      load();
    }
  });

  window.CardLeoAdminReports = Object.freeze({
    version: 58,
    mode: "external-58",
    reload: () => load()
  });

  statusOptions();
  load();
})();