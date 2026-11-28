/**
 * File 57 — assets/js/admin-payouts.js
 *
 * Card Leo Rewards — administrator payout controller.
 *
 * Requires:
 * - File 47: api/admin/payouts.js
 * - File 54: admin/payouts.html
 *
 * File 54 already contains its controller inline.
 * Replacing this file does not require changing File 54.
 * This script stays passive while the inline controller owns the page.
 *
 * To choose this external controller:
 *
 * 1. Remove File 54's complete inline payout-controller script block.
 * 2. Keep data-admin-payouts-version="54" on the body.
 * 3. Change data-admin-payouts-controller="inline" to "external".
 * 4. Add:
 *    <script src="/assets/js/admin-payouts.js" defer></script>
 *
 * Keep all File 54 element IDs.
 * Remove any older member auth guard from the administrator page.
 *
 * Workflow:
 * - Create a mirror for a held or available reward award.
 * - Prepare and APPROVE the payout batch.
 * - Ready a queued payout item.
 * - Process the item or reconcile its saved attempt.
 *
 * Preparing a batch approves it. It is not a preview.
 * Processing a queued item can initiate a transfer after server validation.
 * Processing/unknown items reconcile their saved attempt.
 * Failed items require review.
 *
 * No automatic mutation, automatic retry, or manual mark-paid override.
 *
 * Shares File 54's saved batch journal and request-key namespace.
 * Switching controllers does not discard an uncertain batch request.
 *
 * Page totals are recorded ledger values, not provider account balances.
 */

(function bootAdminPayouts() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootAdminPayouts,
      { once: true }
    );
    return;
  }

  if (window.CardLeoAdminPayouts) {
    return;
  }

  /*
   * File 54 remains the owner until external mode is selected.
   * Never claim the global guard while passive.
   * The inline controller needs that guard for its own initialization.
   */
  if (
    document.body?.dataset.adminPayoutsVersion !== "54" ||
    document.body.dataset.adminPayoutsController !== "external"
  ) {
    return;
  }

  const ids = [
    "statusBanner",
    "actionResult",
    "logoutButton",
    "generateBatchButton",
    "refreshButton",
    "applyFiltersButton",
    "searchInput",
    "statusFilter",
    "monthFilter",
    "viewFilter",
    "batchFilter",
    "limitFilter",
    "queueStatusBadge",
    "pendingPayouts",
    "pendingAmount",
    "paidThisMonth",
    "approvedReferrals",
    "payoutsTableBody",
    "batchId",
    "batchMonth",
    "batchStatus",
    "batchMembers",
    "batchAmount",
    "cardSubtitle",
    "cardStatus",
    "cardWindow",
    "configurationLabel",
    "batchKind",
    "poolPeriodId",
    "requestKey",
    "newRequestKey",
    "previousPage",
    "nextPage",
    "pageLabel",
    "recordDetails",
    "detailGrid",
    "closeDetails"
  ];

  const el = Object.fromEntries(
    ids.map(id => [id, document.getElementById(id)])
  );

  if (Object.values(el).some(value => !value)) {
    return;
  }

  const API = "/api/admin/payouts";

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const KEYS = [
    "cardleo_admin_access_token",
    "cardleo_admin_refresh_token",
    "cardleo_admin_expires_at",
    "cardleo_admin_profile"
  ];

  /*
   * Keep this journal name and request-key prefix compatible with File 54.
   */
  const JOURNAL = "cardleo_admin_payout_batch_v54";

  const statuses = {
    awards: [
      "held",
      "available",
      "reserved",
      "processing",
      "paid",
      "reversed"
    ],
    batches: [
      "draft",
      "approved",
      "processing",
      "completed",
      "failed"
    ],
    items: [
      "queued",
      "processing",
      "settled",
      "failed",
      "unknown"
    ]
  };

  let data = null;
  let loadedToken = null;
  let busy = false;
  let mutating = false;
  let leaving = false;
  let serial = 0;
  let controller = null;
  let cursors = [null];
  let journal = null;
  let journalBlocked = false;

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

  const label = value =>
    String(value ?? "Not verified")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, character => character.toUpperCase());

  const money = value =>
    value == null
      ? "—"
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: "USD"
        }).format(value / 100);

  const date = value =>
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
      ? new Intl.DateTimeFormat("en-US", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "America/New_York"
        }).format(new Date(value)) + " ET"
      : "Not recorded";

  const integer = (value, positive = false) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= (positive ? 1 : 0);

  const isDate = value =>
    typeof value === "string" &&
    Number.isFinite(Date.parse(value));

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

  function notice(
    message,
    type = "",
    target = el.statusBanner
  ) {
    target.textContent = message;

    target.className =
      "status-banner" +
      (message ? " show" : "") +
      (type ? ` ${type}` : "");
  }

  function login() {
    notice(
      "Sign in with your administrator account. No payout records were loaded.",
      "error"
    );

    const link = node("a", " Open admin sign-in");
    link.href = "/admin/index.html";

    el.statusBanner.append(link);
  }

  function sending() {
    const configuration = data?.configuration;

    return (
      !!configuration &&
      configuration.financialProcessingEnabled === true &&
      configuration.payoutsEnabled === true &&
      typeof configuration.expectedStripeLivemode === "boolean"
    );
  }

  function fresh() {
    return (
      !!data &&
      !!loadedToken &&
      loadedToken === token()
    );
  }

  function controls() {
    const locked = busy || mutating || leaving;

    for (const id of [
      "refreshButton",
      "applyFiltersButton",
      "viewFilter",
      "searchInput",
      "statusFilter",
      "batchFilter",
      "limitFilter",
      "batchKind",
      "newRequestKey"
    ]) {
      el[id].disabled = locked;
    }

    el.searchInput.disabled =
      locked || el.viewFilter.value === "batches";

    el.batchFilter.disabled =
      locked || el.viewFilter.value !== "items";

    el.poolPeriodId.disabled =
      locked || el.batchKind.value !== "pool";

    el.generateBatchButton.disabled =
      locked ||
      !fresh() ||
      !sending() ||
      journalBlocked;

    el.previousPage.disabled =
      locked || cursors.length < 2;

    el.nextPage.disabled =
      locked || !data?.pagination.hasMore;

    el.logoutButton.disabled =
      mutating || leaving;

    el.payoutsTableBody.setAttribute(
      "aria-busy",
      String(locked)
    );
  }

  function clear() {
    data = null;
    loadedToken = null;

    for (const id of [
      "pendingPayouts",
      "pendingAmount",
      "paidThisMonth",
      "approvedReferrals",
      "batchId",
      "batchMonth",
      "batchStatus",
      "batchMembers",
      "batchAmount"
    ]) {
      el[id].textContent = "—";
    }

    el.detailGrid.replaceChildren();
    el.recordDetails.hidden = true;

    empty("No verified payout records loaded.");

    el.cardSubtitle.textContent =
      "No verified payout records loaded.";

    el.cardStatus.textContent = "Not verified";

    el.configurationLabel.textContent =
      "Financial configuration not verified.";

    el.queueStatusBadge.textContent = "Not verified";
    el.queueStatusBadge.className = "status-pill pending";
    el.pageLabel.textContent = "No page loaded.";
  }

  function empty(message) {
    const row = node("tr");
    const cell = node("td");

    cell.colSpan = 7;
    cell.append(node("div", message, "empty-box"));
    row.append(cell);

    el.payoutsTableBody.replaceChildren(row);
  }

  function statusOptions() {
    el.statusFilter.replaceChildren(
      new Option("All statuses", ""),
      ...statuses[el.viewFilter.value].map(
        value => new Option(label(value), value)
      )
    );

    el.statusFilter.value = "";
  }

  function query() {
    const view = el.viewFilter.value;
    const status = el.statusFilter.value;
    const limit = Number(el.limitFilter.value);

    const memberId =
      el.searchInput.value.trim().toLowerCase();

    const batchId =
      el.batchFilter.value.trim().toLowerCase();

    if (
      !statuses[view] ||
      !integer(limit, true) ||
      limit > 50 ||
      (status && !statuses[view].includes(status)) ||
      (memberId && !UUID.test(memberId)) ||
      (batchId && !UUID.test(batchId))
    ) {
      throw Error(
        "Use valid member and batch UUIDs and supported filters."
      );
    }

    return {
      view,
      status: status || null,
      limit,
      memberId:
        view === "batches" ? null : memberId || null,
      batchId:
        view === "items" ? batchId || null : null,
      after: cursors.at(-1)
    };
  }

  function validRow(row, view) {
    if (
      !row ||
      !UUID.test(row.id || "") ||
      !statuses[view].includes(row.status) ||
      row.currency !== "USD" ||
      !isDate(row.createdAt)
    ) {
      return false;
    }

    if (view === "batches") {
      return (
        integer(row.plannedCents) &&
        ["rewards", "pool"].includes(row.batchKind) &&
        (
          row.batchKind === "pool"
            ? UUID.test(row.poolPeriodId || "")
            : row.poolPeriodId === null
        ) &&
        (
          !["approved", "processing", "completed"].includes(row.status) ||
          isDate(row.approvedAt)
        ) &&
        (
          row.status !== "completed" ||
          isDate(row.completedAt)
        )
      );
    }

    if (
      !UUID.test(row.memberId || "") ||
      !integer(row.amountCents, true)
    ) {
      return false;
    }

    if (view === "items") {
      return (
        UUID.test(row.batchId || "") &&
        UUID.test(row.awardId || "") &&
        integer(row.attemptCount) &&
        isDate(row.holdReleaseAt) &&
        row.settlementRecorded ===
          (row.status === "settled") &&
        row.providerSettlementVerifiedByThisRead === false &&
        (
          row.status !== "settled" ||
          isDate(row.settledAt)
        )
      );
    }

    const expected = {
      direct: 700,
      second_level: 100,
      bonus: 10000
    };

    return (
      [
        "direct",
        "second_level",
        "bonus",
        "founder_pool"
      ].includes(row.awardKind) &&
      (
        !expected[row.awardKind] ||
        row.amountCents === expected[row.awardKind]
      ) &&
      (
        row.awardKind !== "founder_pool" ||
        UUID.test(row.poolPeriodId || "")
      ) &&
      row.payoutEligibilityVerified === false &&
      row.providerSettlementVerifiedByThisRead === false
    );
  }

  function validate(result, expected) {
    if (
      result?.ok !== true ||
      result.success !== true ||
      result.ledgerSource !== "clr" ||
      result.readOnly !== true ||
      result.providerSettlementVerifiedByThisRead !== false ||
      typeof result.requiresReview !== "boolean" ||
      !Array.isArray(result.rows) ||
      result.rows.length > expected.limit ||
      !result.filters ||
      Object.entries(expected).some(
        ([key, value]) => result.filters[key] !== value
      )
    ) {
      throw Error(
        "The payout response could not be verified."
      );
    }

    const configuration = result.configuration;
    const pagination = result.pagination;

    if (
      !configuration ||
      typeof configuration.financialProcessingEnabled !== "boolean" ||
      typeof configuration.payoutsEnabled !== "boolean" ||
      ![true, false, null].includes(
        configuration.expectedStripeLivemode
      ) ||
      !pagination ||
      pagination.limit !== expected.limit ||
      typeof pagination.hasMore !== "boolean" ||
      (
        pagination.hasMore
          ? (
              result.rows.length !== expected.limit ||
              pagination.nextCursor !==
                result.rows.at(-1)?.id
            )
          : pagination.nextCursor !== null
      )
    ) {
      throw Error(
        "Payout configuration or pagination could not be verified."
      );
    }

    let previous = expected.after;

    for (const row of result.rows) {
      if (
        !validRow(row, expected.view) ||
        (previous && row.id <= previous) ||
        (
          expected.memberId &&
          row.memberId !== expected.memberId
        ) ||
        (
          expected.batchId &&
          row.batchId !== expected.batchId
        ) ||
        (
          expected.status &&
          row.status !== expected.status
        )
      ) {
        throw Error(
          "A payout record could not be verified."
        );
      }

      previous = row.id;
    }

    return result;
  }

  function details(row) {
    if (!fresh()) return;

    const view = data.filters.view;

    const values = {
      "Record ID": row.id,

      "Status": label(row.status),

      "Amount": money(
        view === "batches"
          ? row.plannedCents
          : row.amountCents
      ),

      "Created": date(row.createdAt),

      "Member ID":
        row.memberId || "Not included for batch",

      "Batch ID":
        view === "batches"
          ? row.id
          : row.batchId || "Not assigned in this view",

      "Award ID":
        row.awardId ||
        (view === "awards" ? row.id : "Not included"),

      "Kind":
        label(row.batchKind || row.awardKind),

      "Pool period":
        row.poolPeriodId || "Not included / not applicable",

      "Hold release":
        date(row.holdReleaseAt),

      "Attempt count":
        row.attemptCount ?? "Not included",

      "Recorded settlement":
        view === "items"
          ? row.settlementRecorded
            ? "Recorded settled"
            : "Not recorded settled"
          : "Not verified by this view",

      "Settlement timestamp":
        date(row.settledAt),

      "Provider check":
        "This list did not verify provider settlement",

      "Eligibility":
        "Rechecked by the server when acting; list status alone is insufficient"
    };

    el.detailGrid.replaceChildren(
      ...Object.entries(values).map(([name, value]) => {
        const item = node("div", null, "summary-row");

        item.append(
          node("span", name),
          node("strong", value)
        );

        return item;
      })
    );

    el.recordDetails.hidden = false;

    if (view === "batches") {
      el.batchId.textContent = row.id;
      el.batchMonth.textContent = date(row.createdAt);
      el.batchStatus.textContent = label(row.status);
      el.batchMembers.textContent = "Not included";
      el.batchAmount.textContent = money(row.plannedCents);
    }
  }

  function render() {
    const view = data.filters.view;
    const rows = data.rows;

    let amount = 0;
    let settled = 0;

    for (const row of rows) {
      const value =
        view === "batches"
          ? row.plannedCents
          : row.amountCents;

      amount += value;

      if (!Number.isSafeInteger(amount)) {
        throw Error(
          "Page totals exceed the supported amount."
        );
      }

      if (
        (view === "items" && row.status === "settled") ||
        (view === "awards" && row.status === "paid")
      ) {
        settled += value;
      }

      if (!Number.isSafeInteger(settled)) {
        throw Error(
          "Settled totals exceed the supported amount."
        );
      }
    }

    el.pendingPayouts.textContent = String(rows.length);
    el.pendingAmount.textContent = money(amount);

    el.paidThisMonth.textContent =
      view === "batches" ? "—" : money(settled);

    el.approvedReferrals.textContent = String(
      rows.filter(
        row => ["failed", "unknown"].includes(row.status)
      ).length
    );

    const configuration = data.configuration;

    const mode =
      configuration.expectedStripeLivemode === null
        ? "Environment not configured"
        : configuration.expectedStripeLivemode
          ? "LIVE environment"
          : "TEST environment";

    el.configurationLabel.textContent =
      `${mode} · ` +
      `Financial processing ${configuration.financialProcessingEnabled ? "enabled" : "disabled"} · ` +
      `Payouts ${configuration.payoutsEnabled ? "enabled" : "disabled"}. ` +
      "Existing processing/unknown items can be reconciled " +
      "even when new payouts are disabled.";

    el.cardSubtitle.textContent =
      `${rows.length} ${view} on this page · ` +
      `${money(amount)} recorded`;

    el.cardStatus.textContent =
      sending()
        ? "Server gates apply"
        : "New payouts disabled";

    el.queueStatusBadge.textContent =
      data.requiresReview
        ? "Review required"
        : "Page loaded";

    el.queueStatusBadge.className =
      "status-pill" +
      (data.requiresReview ? " pending" : "");

    el.pageLabel.textContent =
      `Page ${cursors.length} · ${rows.length} records · ` +
      `More pages: ${data.pagination.hasMore ? "yes" : "no"}. ` +
      "No global total supplied.";

    const tableRows = rows.map(row => {
      const tr = node("tr");

      const recordCell = node("td", row.id);

      const memberCell = node(
        "td",
        row.memberId || "Batch record",
        "muted"
      );

      const kindCell = node(
        "td",
        label(row.batchKind || row.awardKind) ||
          row.batchId ||
          "—"
      );

      if (view === "items") {
        kindCell.textContent = row.batchId;
      }

      const amountCell = node(
        "td",
        money(
          view === "batches"
            ? row.plannedCents
            : row.amountCents
        ),
        "money"
      );

      const statusCell = node("td");
      const createdCell = node("td", date(row.createdAt));
      const actionCell = node("td");
      const buttons = node("div", null, "row-actions");

      statusCell.append(
        node(
          "span",
          label(row.status),
          `status-tag ${row.status}`
        )
      );

      function button(title, action, enabled = true) {
        const control = node("button", title, "mini-btn");

        control.type = "button";
        control.disabled = !enabled;

        control.addEventListener("click", () => {
          if (action) {
            runAction(action, row);
          } else {
            details(row);
          }
        });

        buttons.append(control);
      }

      button("View Details", null);

      if (view === "batches") {
        button("View Items", "view_items");
      }

      if (
        view === "awards" &&
        ["held", "available"].includes(row.status)
      ) {
        button(
          "Create Mirror",
          "create_mirror",
          sending() && !journalBlocked
        );
      }

      if (
        view === "items" &&
        row.status === "queued"
      ) {
        button(
          "Ready Item",
          "ready_item",
          sending() && !journalBlocked
        );

        button(
          "Process Item",
          "process_item",
          sending() && !journalBlocked
        );
      }

      if (
        view === "items" &&
        ["processing", "unknown"].includes(row.status)
      ) {
        button(
          "Reconcile Saved Attempt",
          "process_item",
          !journalBlocked
        );
      }

      if (row.status === "failed") {
        buttons.append(
          node("span", "Manual review required", "muted")
        );
      }

      actionCell.append(buttons);

      tr.append(
        recordCell,
        memberCell,
        kindCell,
        amountCell,
        statusCell,
        createdCell,
        actionCell
      );

      return tr;
    });

    if (tableRows.length) {
      el.payoutsTableBody.replaceChildren(...tableRows);
    } else {
      empty("No records match these server filters.");
    }
  }

  async function load(reset = false) {
    if (mutating || leaving) return;

    if (reset) {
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
      "Verifying administrator access and loading payout records…"
    );

    let timer;

    try {
      const accessToken = token();

      if (!accessToken) {
        login();
        return;
      }

      const expected = query();
      const parameters = new URLSearchParams();

      for (const [key, value] of Object.entries(expected)) {
        if (value !== null) {
          parameters.set(key, String(value));
        }
      }

      timer = setTimeout(
        () => activeController.abort(),
        30000
      );

      const response = await fetch(
        `${API}?${parameters}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json"
          },
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          signal: activeController.signal
        }
      );

      if (turn !== serial || leaving) return;

      if (response.status === 401) {
        login();
        return;
      }

      if (response.status === 403) {
        throw Error(
          "Rewards management and audit permissions are required."
        );
      }

      if (response.status === 429) {
        throw Error(
          "Too many requests. Wait before refreshing."
        );
      }

      if (!response.ok) {
        throw Error(
          "Payout records are unavailable. " +
          "Refresh before taking another action."
        );
      }

      const body = await response.json();

      if (turn !== serial || leaving) return;

      if (accessToken !== token()) {
        throw Error(
          "The administrator session changed. Sign in and refresh."
        );
      }

      data = validate(body, expected);
      loadedToken = accessToken;

      render();

      notice(
        "Current server page loaded. Amounts are recorded ledger values; " +
        "provider settlement and payout eligibility were not checked by this read.",
        "success"
      );
    } catch (error) {
      if (turn !== serial || leaving) return;

      clear();

      notice(
        error.name === "AbortError"
          ? "The read timed out. Refresh to try again."
          : error.message ||
            "Payout records could not be verified.",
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

  function restoreJournal() {
    try {
      const saved =
        window.sessionStorage.getItem(JOURNAL);

      if (!saved) return;

      const savedJournal = JSON.parse(saved);

      if (
        !savedJournal ||
        !UUID.test(savedJournal.owner || "") ||
        !/^batch54:[0-9a-f-]{36}$/i.test(savedJournal.key) ||
        !["rewards", "pool"].includes(savedJournal.kind) ||
        (
          savedJournal.kind === "pool"
            ? !UUID.test(savedJournal.period || "")
            : savedJournal.period !== null
        )
      ) {
        throw Error();
      }

      journal = savedJournal;

      el.requestKey.value = savedJournal.key;
      el.batchKind.value = savedJournal.kind;
      el.poolPeriodId.value = savedJournal.period || "";

      notice(
        "A saved batch request is present. " +
        "Keep its key when reviewing or retrying that same request.",
        "warning",
        el.actionResult
      );
    } catch {
      journalBlocked = true;

      notice(
        "Saved batch-request storage could not be verified. " +
        "Actions are blocked; review prior requests before " +
        "clearing this site's session storage.",
        "error",
        el.actionResult
      );
    }
  }

  function saveBatchRequest() {
    const kind = el.batchKind.value;

    const period =
      kind === "pool"
        ? el.poolPeriodId.value.trim().toLowerCase()
        : null;

    if (
      !["rewards", "pool"].includes(kind) ||
      (kind === "pool" && !UUID.test(period))
    ) {
      throw Error(
        "Enter the UUID of an already-approved pool period."
      );
    }

    if (
      journal &&
      (
        journal.kind !== kind ||
        journal.period !== period
      )
    ) {
      throw Error(
        "The saved key belongs to another batch configuration. " +
        "Review that request before choosing New Batch Request."
      );
    }

    /*
     * The administrator token is never persisted in this journal.
     * The server authenticates and authorizes every API request.
     */
    const key =
      journal?.key ||
      `batch54:${window.crypto.randomUUID()}`;

    const candidate = {
      owner:
        journal?.owner ||
        window.crypto.randomUUID(),
      key,
      kind,
      period
    };

    try {
      window.sessionStorage.setItem(
        JOURNAL,
        JSON.stringify(candidate)
      );

      if (
        window.sessionStorage.getItem(JOURNAL) !==
        JSON.stringify(candidate)
      ) {
        throw Error();
      }
    } catch {
      throw Error(
        "The browser cannot safely save the batch request key. " +
        "No request was sent."
      );
    }

    journal = candidate;
    el.requestKey.value = key;

    return {
      action: "prepare_batch",
      requestKey: key,
      batchKind: kind,
      ...(period ? { poolPeriodId: period } : {})
    };
  }

  function verifyAction(result, body, row) {
    if (
      result?.ok !== true ||
      result.success !== true ||
      result.action !== body.action
    ) {
      throw Error(
        "The action outcome could not be verified."
      );
    }

    if (body.action === "prepare_batch") {
      if (
        !validRow(result.batch, "batches") ||
        result.batch.batchKind !== body.batchKind ||
        (result.batch.poolPeriodId || null) !==
          (body.poolPeriodId || null) ||
        result.batchApproved !== true ||
        result.transferred !== false
      ) {
        throw Error(
          "Batch approval outcome requires review."
        );
      }

      return (
        `Batch ${result.batch.id} is recorded approved. ` +
        "No transfer was requested by this batch-preparation action. " +
        `Keep request key ${body.requestKey}.`
      );
    }

    if (body.action === "create_mirror") {
      if (
        result.awardId !== row.id ||
        !UUID.test(result.allowanceId || "") ||
        typeof result.created !== "boolean" ||
        result.transferred !== false
      ) {
        throw Error(
          "Mirror outcome requires review."
        );
      }

      return (
        `Ledger mirror ${result.allowanceId} ` +
        `${result.created ? "created" : "already exists"}. ` +
        "No transfer was requested."
      );
    }

    if (body.action === "ready_item") {
      if (
        result.itemId !== row.id ||
        !UUID.test(result.allowanceId || "") ||
        result.ready !== true ||
        result.transferred !== false
      ) {
        throw Error(
          "Readiness outcome requires review."
        );
      }

      return (
        `Item ${row.id} is ready. ` +
        "No transfer was requested by this readiness action."
      );
    }

    if (
      !validRow(result.item, "items") ||
      result.item.id !== row.id ||
      result.item.memberId !== row.memberId ||
      result.item.awardId !== row.awardId ||
      result.item.batchId !== row.batchId ||
      result.item.amountCents !== row.amountCents ||
      !UUID.test(result.allowanceId || "")
    ) {
      throw Error(
        "Processing outcome requires review."
      );
    }

    if (
      result.funded === true &&
      result.processing === false &&
      result.item.status === "settled" &&
      result.providerSettlementVerifiedByFundingWorkflow === true
    ) {
      return (
        `Item ${row.id}: settlement was verified by the funding ` +
        "workflow and recorded in the ledger."
      );
    }

    if (
      result.funded === false &&
      result.processing === true &&
      ["processing", "unknown"].includes(result.item.status) &&
      result.providerSettlementVerifiedByFundingWorkflow === false
    ) {
      return (
        `Item ${row.id}: ${result.item.status}. ` +
        "Settlement is not confirmed. Reconcile the saved attempt; " +
        "do not create a replacement transfer."
      );
    }

    throw Error(
      "Processing returned no verified settlement or pending outcome."
    );
  }

  async function runAction(action, row = null) {
    if (
      busy ||
      mutating ||
      leaving ||
      !fresh() ||
      journalBlocked
    ) {
      return;
    }

    if (action === "view_items") {
      el.viewFilter.value = "items";
      statusOptions();

      el.searchInput.value = "";
      el.batchFilter.value = row.id;

      load(true);
      return;
    }

    const reconcile =
      action === "process_item" &&
      ["processing", "unknown"].includes(row?.status);

    if (!sending() && !reconcile) return;

    if (
      row &&
      !data.rows.some(current => current === row)
    ) {
      return;
    }

    let body;

    try {
      if (action === "prepare_batch") {
        body = saveBatchRequest();
      } else if (
        action === "create_mirror" &&
        data.filters.view === "awards" &&
        ["held", "available"].includes(row.status)
      ) {
        body = {
          action,
          awardId: row.id
        };
      } else if (
        action === "ready_item" &&
        data.filters.view === "items" &&
        row.status === "queued"
      ) {
        body = {
          action,
          itemId: row.id
        };
      } else if (
        action === "process_item" &&
        data.filters.view === "items" &&
        ["queued", "processing", "unknown"].includes(row.status)
      ) {
        body = {
          action,
          itemId: row.id
        };
      } else {
        return;
      }
    } catch (error) {
      notice(
        error.message,
        "error",
        el.actionResult
      );

      return;
    }

    const environment =
      data.configuration.expectedStripeLivemode === true
        ? "LIVE"
        : data.configuration.expectedStripeLivemode === false
          ? "TEST"
          : "UNCONFIGURED";

    const explanation =
      action === "prepare_batch"
        ? (
            `Prepare AND APPROVE a ${body.batchKind} batch in ${environment}? ` +
            "This reserves eligible awards and is not a preview. " +
            "Mirrors must exist first. " +
            `Request key: ${body.requestKey}`
          )
        : action === "create_mirror"
          ? (
              `Create a ledger mirror for award ${row.id} ` +
              `(${money(row.amountCents)})? This does not send money.`
            )
          : action === "ready_item"
            ? (
                `Check and ready item ${row.id} ` +
                `(${money(row.amountCents)})? This does not send money.`
              )
            : reconcile
              ? (
                  `Reconcile the saved attempt for ${row.id} in ${environment}? ` +
                  "Do not create a replacement transfer."
                )
              : (
                  `Process item ${row.id} for ${money(row.amountCents)} ` +
                  `in ${environment}? This can initiate a transfer to the ` +
                  "saved member destination. The server rechecks all payout gates."
                );

    if (!window.confirm(explanation)) return;

    const accessToken = loadedToken;

    if (accessToken !== token()) return;

    body.confirm = true;
    mutating = true;

    const turn = ++serial;

    controller?.abort();

    const activeController = new AbortController();
    controller = activeController;

    const timer = setTimeout(
      () => activeController.abort(),
      35000
    );

    /*
     * Remove clickable rows while a mutation may be in flight.
     * Never retry this mutation automatically.
     */
    clear();
    controls();

    notice(
      "Action submitted. Waiting for a verified outcome; do not close or retry.",
      "warning",
      el.actionResult
    );

    try {
      const response = await fetch(API, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: activeController.signal,
        body: JSON.stringify(body)
      });

      if (turn !== serial || leaving) return;

      const result = await response.json();

      if (turn !== serial || leaving) return;

      if (accessToken !== token()) {
        throw Error(
          "The administrator session changed while the action was running."
        );
      }

      if (!response.ok) {
        throw Error(
          response.status === 403
            ? "Administrator permission or payout origin was rejected."
            : response.status === 401
              ? "Administrator sign-in is required."
              : response.status === 429
                ? "Rate limit reached."
                : "The server did not confirm the requested action."
        );
      }

      const outcome = verifyAction(result, body, row);

      notice(
        outcome + " Refresh the records before another action.",
        result.processing ? "warning" : "success",
        el.actionResult
      );
    } catch (error) {
      if (turn !== serial || leaving) return;

      notice(
        "Outcome not confirmed. The request may have taken effect. " +
        "Refresh and review the saved record before another action. " +
        "No automatic retry was made." +
        (
          body.action === "prepare_batch"
            ? ` Keep the same batch request key: ${body.requestKey}.`
            : row
              ? ` Record: ${row.id}.`
              : ""
        ),
        "error",
        el.actionResult
      );
    } finally {
      clearTimeout(timer);
      mutating = false;

      if (turn === serial) {
        controls();

        notice(
          "Refresh to verify current payout records before continuing.",
          "warning"
        );
      }
    }
  }

  function newKey() {
    if (
      busy ||
      mutating ||
      leaving ||
      journalBlocked
    ) {
      return;
    }

    const confirmed = window.confirm(
      "Start a different batch request? Confirm you have reviewed the prior " +
      "request and any approved batch. A new key can create a separate batch; " +
      "it must not be used to retry an uncertain outcome."
    );

    if (!confirmed) return;

    try {
      window.sessionStorage.removeItem(JOURNAL);

      if (
        window.sessionStorage.getItem(JOURNAL) !== null
      ) {
        throw Error();
      }

      journal = null;
      el.requestKey.value = "";

      notice(
        "A new key will be saved when you next choose Prepare / Approve Batch.",
        "warning",
        el.actionResult
      );
    } catch {
      journalBlocked = true;

      notice(
        "The saved request could not be cleared. Actions are blocked.",
        "error",
        el.actionResult
      );
    }

    controls();
  }

  function logout() {
    if (mutating || leaving) return;

    leaving = true;
    serial += 1;

    controller?.abort();

    clear();
    controls();

    let failed = false;

    for (const store of ["sessionStorage", "localStorage"]) {
      try {
        for (const key of KEYS) {
          window[store].removeItem(key);
        }

        if (
          KEYS.some(
            key => window[store].getItem(key) !== null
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
        "Saved admin-session values could not all be cleared. " +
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

  el.viewFilter.addEventListener("change", () => {
    statusOptions();

    el.searchInput.value = "";
    el.batchFilter.value = "";

    load(true);
  });

  for (const id of ["statusFilter", "limitFilter"]) {
    el[id].addEventListener(
      "change",
      () => load(true)
    );
  }

  for (const id of ["searchInput", "batchFilter"]) {
    el[id].addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        load(true);
      }
    });
  }

  el.batchKind.addEventListener(
    "change",
    controls
  );

  el.generateBatchButton.addEventListener(
    "click",
    () => runAction("prepare_batch")
  );

  el.newRequestKey.addEventListener(
    "click",
    newKey
  );

  el.previousPage.addEventListener("click", () => {
    if (
      busy ||
      mutating ||
      cursors.length < 2
    ) {
      return;
    }

    cursors.pop();
    load();
  });

  el.nextPage.addEventListener("click", () => {
    if (
      busy ||
      mutating ||
      !data?.pagination.hasMore
    ) {
      return;
    }

    cursors.push(data.pagination.nextCursor);
    load();
  });

  el.closeDetails.addEventListener("click", () => {
    el.detailGrid.replaceChildren();
    el.recordDetails.hidden = true;
  });

  el.logoutButton.addEventListener(
    "click",
    logout
  );

  window.addEventListener("pagehide", () => {
    serial += 1;
    controller?.abort();

    clear();
    notice("", "", el.actionResult);
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      busy = false;
      mutating = false;
      leaving = false;

      load();
    }
  });

  window.CardLeoAdminPayouts = Object.freeze({
    version: 57,
    mode: "external-57",
    reload: () => load()
  });

  statusOptions();
  restoreJournal();
  load();
})();