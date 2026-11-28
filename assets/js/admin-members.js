/**
 * File 56 — assets/js/admin-members.js
 *
 * Card Leo Rewards — verified, read-only administrator member directory.
 *
 * Requires:
 * - File 49: /api/admin/members
 * - File 53: admin/members.html
 *
 * File 53 already contains its controller inline.
 * This file stays passive while that controller owns the page.
 * Replacing this JavaScript file does not require changing File 53.
 *
 * To select this external controller instead:
 *
 * 1. Remove File 53's complete inline member-controller script block.
 * 2. Keep data-admin-members-version="53" on the body.
 * 3. Change data-admin-members-controller="inline" to "external".
 * 4. Add:
 *    <script src="/assets/js/admin-members.js" defer></script>
 *
 * Keep all File 53 element IDs.
 * Remove any older member auth guard from the administrator page.
 *
 * Uses the administrator bearer token.
 * Server authorization remains authoritative.
 *
 * No manual paid flag, suspension, money transfer, or deletion occurs here.
 * Global summaries come from the API.
 * The table and CSV contain one server page.
 */

(function bootAdminMembers() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootAdminMembers,
      { once: true }
    );

    return;
  }

  if (window.CardLeoAdminMembers) {
    return;
  }

  /*
   * File 53 owns its inline controller unless explicitly switched.
   *
   * Do not set CardLeoAdminMembers while passive.
   * File 53 needs that global boot guard for its inline controller.
   */
  if (
    document.body?.dataset.adminMembersVersion !== "53" ||
    document.body.dataset.adminMembersController !== "external"
  ) {
    return;
  }

  const $ = id => document.getElementById(id);

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const STATES = [
    "AL", "AK", "AZ", "AR", "CA",
    "CO", "CT", "DE", "FL", "GA",
    "HI", "ID", "IL", "IN", "IA",
    "KS", "KY", "LA", "ME", "MD",
    "MA", "MI", "MN", "MS", "MO",
    "MT", "NE", "NV", "NH", "NJ",
    "NM", "NY", "NC", "ND", "OH",
    "OK", "OR", "PA", "RI", "SC",
    "SD", "TN", "TX", "UT", "VT",
    "VA", "WA", "WV", "WI", "WY"
  ];

  const KEYS = [
    "cardleo_admin_access_token",
    "cardleo_admin_refresh_token",
    "cardleo_admin_expires_at",
    "cardleo_admin_profile"
  ];

  const ids = [
    "statusBanner",
    "refreshButton",
    "exportButton",
    "logoutButton",
    "searchInput",
    "statusFilter",
    "paymentFilter",
    "accessFilter",
    "membershipTypeFilter",
    "stateFilter",
    "sortFilter",
    "limitFilter",
    "clearFiltersButton",
    "membersBadge",
    "membersTableBody",
    "totalMembers",
    "activePaidMembers",
    "pendingMembers",
    "accessReadyMembers",
    "cardMembers",
    "suspendedMembers",
    "activeFounders",
    "previewSubtitle",
    "previewStatus",
    "memberModal",
    "memberModalTitle",
    "memberModalSubtitle",
    "memberDetails",
    "closeModalButton",
    "modalMarkPaidButton",
    "modalSuspendButton",
    "modalCloseButton",
    "previousPage",
    "nextPage",
    "pageLabel"
  ];

  const el = Object.fromEntries(
    ids.map(id => [id, $(id)])
  );

  if (Object.values(el).some(value => !value)) {
    return;
  }

  let busy = false;
  let signingOut = false;
  let request = 0;
  let controller = null;
  let debounce = null;
  let page = 1;
  let data = null;
  let loadedToken = null;
  let returnFocus = null;

  const text = value =>
    typeof value === "string" ? value : "";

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

  const date = value =>
    value && Number.isFinite(Date.parse(value))
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          dateStyle: "medium",
          timeStyle: "short"
        }).format(new Date(value)) + " ET"
      : "Not verified";

  const integer = value =>
    value === null ||
    (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0
    );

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

  function banner(message, type = "") {
    el.statusBanner.textContent = message;

    el.statusBanner.className =
      "banner" +
      (message ? " show" : "") +
      (type ? ` ${type}` : "");
  }

  function login(message) {
    banner(message, "error");

    const link = node("a", " Open admin sign-in");
    link.href = "/admin/index.html";

    el.statusBanner.append(link);
  }

  function controls() {
    el.refreshButton.disabled = busy || signingOut;

    el.exportButton.disabled =
      busy ||
      !data?.members.length ||
      signingOut;

    el.logoutButton.disabled = signingOut;

    el.previousPage.disabled =
      busy ||
      !data ||
      !data.pagination.hasPreviousPage;

    el.nextPage.disabled =
      busy ||
      !data ||
      !data.pagination.hasNextPage;

    el.modalMarkPaidButton.disabled = true;
    el.modalSuspendButton.disabled = true;

    el.membersTableBody.setAttribute(
      "aria-busy",
      String(busy)
    );
  }

  function empty(message) {
    const row = node("tr");
    const cell = node("td");

    cell.colSpan = 11;
    cell.append(node("div", message, "empty"));
    row.append(cell);

    el.membersTableBody.replaceChildren(row);
  }

  function closeModal() {
    el.memberModal.classList.remove("open");
    el.memberModal.setAttribute("aria-hidden", "true");
    el.memberDetails.replaceChildren();

    if (returnFocus?.isConnected) {
      returnFocus.focus();
    }

    returnFocus = null;
  }

  function clear() {
    data = null;
    loadedToken = null;

    closeModal();

    for (const id of [
      "totalMembers",
      "activePaidMembers",
      "pendingMembers",
      "accessReadyMembers",
      "cardMembers",
      "suspendedMembers",
      "activeFounders"
    ]) {
      el[id].textContent = "—";
    }

    empty("No verified member records loaded.");

    el.membersBadge.textContent = "Not verified";
    el.membersBadge.className = "status-pill loading";

    el.previewSubtitle.textContent =
      "Administrator access and current member records must be verified.";

    el.previewStatus.textContent = "Not verified";
    el.pageLabel.textContent = "No page loaded.";
  }

  function filters() {
    return {
      search: el.searchInput.value.trim().toLowerCase(),
      status: el.statusFilter.value || "all",
      payment: el.paymentFilter.value || "all",
      access: el.accessFilter.value || "all",
      membershipType: el.membershipTypeFilter.value || "all",
      state: el.stateFilter.value || "ALL",
      sort: el.sortFilter.value || "newest",
      limit: Number(el.limitFilter.value),
      page
    };
  }

  function validate(payload, expected) {
    const result = payload?.data;

    if (
      payload?.ok !== true ||
      payload.success !== true ||
      !result ||
      result.authenticated !== true ||
      result.readOnly !== true ||
      result.ledgerSource !== "clr" ||
      !UUID.test(result.admin?.id || "") ||
      typeof result.partial !== "boolean" ||
      ![
        "canManageMembers",
        "canManageRewards",
        "canViewAuditLogs"
      ].every(
        key => result.admin.permissions?.[key] === true
      )
    ) {
      throw new Error(
        "The member response could not be verified."
      );
    }

    if (
      !result.filters ||
      Object.entries(expected).some(
        ([key, value]) => result.filters[key] !== value
      )
    ) {
      throw new Error(
        "The response does not match the requested filters."
      );
    }

    const pagination = result.pagination;

    if (
      !pagination ||
      ![
        pagination.page,
        pagination.limit,
        pagination.total,
        pagination.totalPages,
        pagination.from,
        pagination.to
      ].every(
        value =>
          typeof value === "number" &&
          Number.isSafeInteger(value) &&
          value >= 0
      ) ||
      pagination.page !== expected.page ||
      pagination.limit !== expected.limit ||
      pagination.limit < 1 ||
      pagination.limit > 250 ||
      pagination.totalPages !==
        Math.max(
          1,
          Math.ceil(pagination.total / pagination.limit)
        ) ||
      pagination.hasNextPage !==
        (pagination.page < pagination.totalPages) ||
      pagination.hasPreviousPage !==
        (pagination.page > 1) ||
      !Array.isArray(result.members) ||
      result.members.length > expected.limit ||
      result.count !== result.members.length ||
      result.total !== pagination.total
    ) {
      throw new Error(
        "Member pagination could not be verified."
      );
    }

    const start =
      (pagination.page - 1) * pagination.limit;

    if (
      pagination.from !==
        (result.members.length ? start + 1 : 0) ||
      pagination.to !==
        (
          result.members.length
            ? start + result.members.length
            : 0
        ) ||
      start + result.members.length >
        Math.max(start, pagination.total)
    ) {
      throw new Error(
        "The member page range could not be verified."
      );
    }

    if (
      !result.summary ||
      ![
        "totalMembers",
        "activePaidMembers",
        "pendingPayments",
        "accessPerksReady",
        "cardsIssued",
        "suspended",
        "activeLifetimeFounders"
      ].every(key => integer(result.summary[key])) ||
      result.summary.totalMembers === null ||
      result.summary.totalMembers < pagination.total
    ) {
      throw new Error(
        "Global member counts could not be verified."
      );
    }

    const seen = new Set();

    for (const member of result.members) {
      if (
        !UUID.test(member.id || "") ||
        seen.has(member.id) ||
        ![
          "regular",
          "founder",
          "unknown"
        ].includes(member.membershipType) ||
        typeof member.membershipVerified !== "boolean" ||
        ![true, false, null].includes(member.active) ||
        ![true, false, null].includes(
          member.isLifetimeFounder
        ) ||
        !member.access ||
        !member.card ||
        !member.growthPool ||
        !member.referrals ||
        !member.rewards ||
        !member.allowance ||
        typeof member.requiresReview !== "boolean"
      ) {
        throw new Error(
          "A member record could not be verified."
        );
      }

      seen.add(member.id);

      if (
        ![
          member.monthlyFeeAmount,
          member.activationFeeAmount
        ].every(
          value =>
            value === null ||
            (
              typeof value === "number" &&
              Number.isFinite(value) &&
              value >= 0
            )
        ) ||
        ![
          member.rewards.totalEarnedCents,
          member.allowance.availableCents,
          member.allowance.pendingCents,
          member.growthPool.contributionCents,
          member.directReferrals,
          member.teamReferrals,
          member.totalReferrals
        ].every(integer)
      ) {
        throw new Error(
          "A member amount or count could not be verified."
        );
      }

      if (
        member.isLifetimeFounder === true &&
        (
          member.membershipType !== "founder" ||
          !STATES.includes(member.founderState) ||
          !Number.isInteger(member.founderSeatNumber) ||
          member.founderSeatNumber < 1 ||
          member.founderSeatNumber > 100 ||
          member.monthlyFeeAmount !== 0 ||
          member.activationFeeAmount !== 0 ||
          member.billingDay !== null ||
          member.paymentRequired !== false
        )
      ) {
        throw new Error(
          "Founder membership terms could not be verified."
        );
      }

      if (
        expected.membershipType !== "all" &&
        member.membershipType !== expected.membershipType
      ) {
        throw new Error(
          "The membership filter could not be verified."
        );
      }

      if (
        expected.state !== "ALL" &&
        member.state !== expected.state
      ) {
        throw new Error(
          "The state filter could not be verified."
        );
      }
    }

    return result;
  }

  function tag(value, color = "gold") {
    return node("span", value, `tag ${color}`);
  }

  function openMember(member, button) {
    if (!data || loadedToken !== token()) {
      return;
    }

    returnFocus = button;

    el.memberModalTitle.textContent =
      text(member.fullName) || "Card Leo Member";

    el.memberModalSubtitle.textContent =
      text(member.email) || member.id;

    const values = {
      "Member ID": member.id,

      "Membership type": label(member.membershipType),

      "Benefits":
        member.active === true
          ? "Active"
          : member.active === false
            ? "Inactive"
            : "Not verified",

      "Lifetime founder":
        member.isLifetimeFounder === true
          ? "Verified"
          : member.membershipType === "founder"
            ? "Review required"
            : "Not a verified founder",

      "Permanent founder state":
        member.founderState ||
        "Not applicable / not verified",

      "Founder seat":
        member.founderSeatNumber ||
        "Not applicable / not verified",

      "Phone": member.phone || "Not provided",

      "Membership status":
        label(member.membershipStatus),

      "Payment status":
        label(member.paymentStatus),

      "Stored payment flag":
        text(member.storedPaymentStatus) || "Not provided",

      "Approval":
        label(member.approvalStatus) || "Not recorded",

      "Enrollment fee":
        member.activationFeeAmount == null
          ? "Not verified"
          : money(
              Math.round(member.activationFeeAmount * 100)
            ),

      "Monthly membership fee":
        member.monthlyFeeAmount == null
          ? "Not verified"
          : money(
              Math.round(member.monthlyFeeAmount * 100)
            ),

      "Billing day":
        member.membershipType === "founder"
          ? "None for founder membership"
          : member.billingDay ?? "Not verified",

      "Access sync status":
        label(member.access.status),

      "Access membership eligibility":
        member.access.membershipEligible === true
          ? "Eligible"
          : member.access.membershipEligible === false
            ? "Not eligible"
            : "Not verified",

      "Access identifier":
        member.accessMemberIdentifier || "Not recorded",

      "Access last sync":
        date(member.accessSyncedAt),

      "Card":
        label(member.card.status),

      "Card balance":
        "Not verified by this directory",

      "Personal referrals":
        count(member.directReferrals),

      "Second-level referrals":
        count(member.teamReferrals),

      "Recorded rewards including held":
        money(member.rewards.totalEarnedCents),

      "Held rewards":
        money(member.allowance.pendingCents),

      "Available ledger rewards":
        money(member.allowance.availableCents),

      "Reserved rewards":
        money(member.allowance.reservedCents),

      "Processing rewards":
        money(member.allowance.processingCents),

      "Recorded settled payouts":
        money(member.allowance.paidCents),

      "Recruitment bonuses":
        money(member.rewards.bonusEarnedCents),

      "Founder pool awards":
        money(member.rewards.founderPoolEarnedCents),

      "Paid monthly pool contributions":
        money(member.growthPool.contributionCents),

      "Pool contribution note":
        "Company pool allocation; not a personal reward",

      "Open support tickets":
        count(member.openSupportTickets),

      "Admin notes":
        count(member.noteCount),

      "Joined":
        date(member.createdAt),

      "Stripe customer record":
        member.stripeCustomerId || "Not recorded",

      "Stripe subscription record":
        member.stripeSubscriptionId || "Not recorded",

      "Review":
        member.requiresReview
          ? "Review required"
          : "No additional record review flagged"
    };

    el.memberDetails.replaceChildren(
      ...Object.entries(values).map(([name, value]) => {
        const item = node("div", null, "detail");

        item.append(
          node("span", name, "detail-label"),
          node("div", value, "detail-value")
        );

        return item;
      })
    );

    el.modalMarkPaidButton.disabled = true;
    el.modalSuspendButton.disabled = true;

    el.memberModal.classList.add("open");
    el.memberModal.setAttribute("aria-hidden", "false");

    el.closeModalButton.focus();
  }

  function render(result) {
    const summary = result.summary;

    const summaryFields = {
      totalMembers: "totalMembers",
      activePaidMembers: "activePaidMembers",
      pendingMembers: "pendingPayments",
      accessReadyMembers: "accessPerksReady",
      cardMembers: "cardsIssued",
      suspendedMembers: "suspended",
      activeFounders: "activeLifetimeFounders"
    };

    for (const [id, key] of Object.entries(summaryFields)) {
      el[id].textContent = count(summary[key]);
    }

    el.previewSubtitle.textContent =
      `${count(summary.totalMembers)} registered accounts · ` +
      `${count(summary.activeLifetimeFounders)} active lifetime founders. ` +
      "Global totals are independent of the current page.";

    el.previewStatus.textContent =
      result.partial ? "Review required" : "Records verified";

    el.membersBadge.textContent =
      `${result.members.length} on page · ` +
      `${count(result.total)} matching`;

    el.membersBadge.className =
      "status-pill " +
      (result.partial ? "loading" : "ready");

    const rows = result.members.map(member => {
      const row = node("tr");

      const identityCell = node("td");

      identityCell.append(
        node(
          "strong",
          text(member.fullName) || "Card Leo Member"
        ),
        node("div", member.id, "muted")
      );

      const contactCell = node("td");

      contactCell.append(
        node(
          "div",
          text(member.email) || "Email unavailable"
        ),
        node(
          "div",
          text(member.phone) || "Phone unavailable",
          "muted"
        )
      );

      const membershipCell = node("td");

      const membershipLabel =
        member.membershipType === "founder"
          ? member.isLifetimeFounder
            ? "Lifetime founder"
            : "Founder review"
          : member.membershipType === "regular"
            ? "Regular member"
            : "Not verified";

      const benefitsLabel =
        member.active === true
          ? "Benefits active"
          : member.active === false
            ? "Benefits inactive"
            : "Benefits not verified";

      membershipCell.append(
        tag(membershipLabel),
        node("div", benefitsLabel, "muted")
      );

      const paymentCell = node("td");

      paymentCell.append(
        tag(
          label(member.paymentStatus),
          member.paid === true ? "green" : "gold"
        ),
        node(
          "div",
          member.membershipType === "founder"
            ? "No regular enrollment or monthly charges"
            : "Stored billing status; see details",
          "muted"
        )
      );

      const accessCell = node("td");

      accessCell.append(
        tag(label(member.access.status)),
        node("div", "Stored sync flags", "muted")
      );

      const cardCell = node("td");

      cardCell.append(
        node("div", label(member.card.status)),
        node(
          "div",
          member.cardLastFour
            ? `Ending ${member.cardLastFour}`
            : "Balance not verified",
          "muted"
        )
      );

      const poolCell = node("td");

      poolCell.append(
        node(
          "div",
          money(member.growthPool.contributionCents)
        ),
        node(
          "div",
          "Recorded pool contribution",
          "muted"
        )
      );

      const referralCell = node("td");

      referralCell.append(
        node(
          "div",
          `${count(member.directReferrals)} personal`
        ),
        node(
          "div",
          `${count(member.teamReferrals)} second-level`,
          "muted"
        )
      );

      const rewardCell = node("td");

      rewardCell.append(
        node(
          "strong",
          money(member.rewards.totalEarnedCents)
        ),
        node(
          "div",
          `Available ${money(member.allowance.availableCents)} · ` +
          `Held ${money(member.allowance.pendingCents)}`,
          "muted"
        )
      );

      const joinedCell = node(
        "td",
        date(member.createdAt)
      );

      const actionCell = node("td");

      const button = node(
        "button",
        "View details",
        "button button-secondary"
      );

      button.type = "button";

      button.addEventListener(
        "click",
        () => openMember(member, button)
      );

      actionCell.append(button);

      row.append(
        identityCell,
        contactCell,
        membershipCell,
        paymentCell,
        accessCell,
        cardCell,
        poolCell,
        referralCell,
        rewardCell,
        joinedCell,
        actionCell
      );

      return row;
    });

    if (rows.length) {
      el.membersTableBody.replaceChildren(...rows);
    } else {
      empty("No member records match these filters.");
    }

    el.pageLabel.textContent =
      `Page ${result.pagination.page} of ` +
      `${result.pagination.totalPages} · ` +
      `${count(result.pagination.from)}–` +
      `${count(result.pagination.to)} of ` +
      `${count(result.total)} matching records`;

    banner(
      result.partial
        ? (
            "Some records are unavailable or require review. " +
            "Unknown amounts are shown as —. " +
            "CSV exports contain only the currently loaded page."
          )
        : (
            "Member directory loaded. Global totals cover all members; " +
            "the table and CSV contain the selected page."
          ),
      result.partial ? "warning" : "success"
    );
  }

  async function loadMembers() {
    if (signingOut) return;

    clearTimeout(debounce);

    const requestNumber = ++request;

    controller?.abort();

    const activeController = new AbortController();
    controller = activeController;

    busy = true;

    clear();
    controls();

    banner(
      "Verifying administrator access and loading the member directory…"
    );

    let timer;

    try {
      const accessToken = token();

      if (!accessToken) {
        login(
          "Sign in with your administrator account to view member records."
        );

        return;
      }

      const expected = filters();
      const parameters = new URLSearchParams();

      for (const [key, value] of Object.entries(expected)) {
        parameters.set(key, String(value));
      }

      timer = setTimeout(
        () => activeController.abort(),
        30000
      );

      const response = await fetch(
        `/api/admin/members?${parameters}`,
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

      if (requestNumber !== request || signingOut) {
        return;
      }

      if (response.status === 401) {
        login(
          "Your administrator session needs sign-in. " +
          "No member records were loaded."
        );

        return;
      }

      if (response.status === 403) {
        throw new Error(
          "This directory requires member management, " +
          "rewards management and audit permissions."
        );
      }

      if (response.status === 429) {
        throw new Error(
          "Too many requests. Wait briefly before refreshing."
        );
      }

      if (!response.ok) {
        throw new Error(
          "Member records are unavailable. Refresh to try again."
        );
      }

      const body = await response.json();

      if (requestNumber !== request || signingOut) {
        return;
      }

      if (token() !== accessToken) {
        throw new Error(
          "The administrator session changed. " +
          "Refresh after signing in."
        );
      }

      data = validate(body, expected);
      loadedToken = accessToken;

      render(data);
    } catch (error) {
      if (requestNumber !== request || signingOut) {
        return;
      }

      clear();

      el.membersBadge.textContent = "Unavailable";

      banner(
        error.name === "AbortError"
          ? "The request timed out. Refresh to try again."
          : error.message ||
            "Member records could not be verified.",
        "error"
      );
    } finally {
      clearTimeout(timer);

      if (requestNumber === request) {
        busy = false;
        controls();
      }
    }
  }

  function schedule() {
    if (signingOut) return;

    page = 1;
    request += 1;

    controller?.abort();
    busy = false;

    clear();
    controls();

    clearTimeout(debounce);

    debounce = setTimeout(
      loadMembers,
      300
    );
  }

  function csvCell(value) {
    let cell =
      value == null
        ? "Not verified"
        : String(value);

    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(cell)) {
      cell = "'" + cell;
    }

    return '"' + cell.replaceAll('"', '""') + '"';
  }

  function exportCsv() {
    if (
      busy ||
      !data?.members.length ||
      loadedToken !== token()
    ) {
      return;
    }

    const headers = [
      "Member ID",
      "Name",
      "Email",
      "Phone",
      "Membership type",
      "Membership status",
      "Benefits active",
      "Payment status",
      "Stored payment flag",
      "Lifetime founder verified",
      "Founder state",
      "Founder seat",
      "Access sync status",
      "Access identifier",
      "Card status",
      "Personal referrals",
      "Second-level referrals",
      "Recorded earned USD including held",
      "Held USD",
      "Available ledger USD",
      "Founder pool contribution USD",
      "Enrollment fee USD",
      "Monthly fee USD",
      "Billing day",
      "Joined"
    ];

    const rows = data.members.map(member => [
      member.id,
      member.fullName,
      member.email,
      member.phone,
      member.membershipType,
      member.membershipStatus,
      member.active,
      member.paymentStatus,
      member.storedPaymentStatus,
      member.isLifetimeFounder,
      member.founderState,
      member.founderSeatNumber,
      member.access.status,
      member.accessMemberIdentifier,
      member.card.status,
      member.directReferrals,
      member.teamReferrals,

      member.rewards.totalEarnedCents == null
        ? null
        : member.rewards.totalEarnedCents / 100,

      member.allowance.pendingCents == null
        ? null
        : member.allowance.pendingCents / 100,

      member.allowance.availableCents == null
        ? null
        : member.allowance.availableCents / 100,

      member.growthPool.contributionCents == null
        ? null
        : member.growthPool.contributionCents / 100,

      member.activationFeeAmount,
      member.monthlyFeeAmount,
      member.billingDay,
      member.createdAt
    ]);

    const blob = new Blob(
      [
        [headers, ...rows]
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
      `cardleo-members-page-${data.pagination.page}.csv`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(
      () => URL.revokeObjectURL(url),
      1000
    );

    banner(
      `${data.members.length} records from the current page exported. ` +
      "This is not an export of every member.",
      "success"
    );
  }

  function logout() {
    if (signingOut) return;

    signingOut = true;
    request += 1;

    controller?.abort();
    clearTimeout(debounce);

    busy = false;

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
      signingOut = false;
      controls();

      banner(
        "The browser could not clear all saved admin-session values. " +
        "Clear this site's storage before leaving a shared device.",
        "error"
      );

      return;
    }

    window.location.assign("/admin/index.html");
  }

  for (const state of STATES) {
    el.stateFilter.add(
      new Option(state, state)
    );
  }

  el.searchInput.addEventListener(
    "input",
    schedule
  );

  for (const id of [
    "statusFilter",
    "paymentFilter",
    "accessFilter",
    "membershipTypeFilter",
    "stateFilter",
    "sortFilter",
    "limitFilter"
  ]) {
    el[id].addEventListener("change", () => {
      page = 1;
      loadMembers();
    });
  }

  el.clearFiltersButton.addEventListener("click", () => {
    el.searchInput.value = "";

    for (const id of [
      "statusFilter",
      "paymentFilter",
      "accessFilter",
      "membershipTypeFilter",
      "stateFilter"
    ]) {
      el[id].value = "";
    }

    el.sortFilter.value = "newest";
    el.limitFilter.value = "50";

    page = 1;

    loadMembers();
  });

  el.previousPage.addEventListener("click", () => {
    if (
      busy ||
      !data?.pagination.hasPreviousPage
    ) {
      return;
    }

    page = data.pagination.page - 1;

    loadMembers();
  });

  el.nextPage.addEventListener("click", () => {
    if (
      busy ||
      !data?.pagination.hasNextPage
    ) {
      return;
    }

    page = data.pagination.page + 1;

    loadMembers();
  });

  el.refreshButton.addEventListener(
    "click",
    loadMembers
  );

  el.exportButton.addEventListener(
    "click",
    exportCsv
  );

  el.logoutButton.addEventListener(
    "click",
    logout
  );

  el.closeModalButton.addEventListener(
    "click",
    closeModal
  );

  el.modalCloseButton.addEventListener(
    "click",
    closeModal
  );

  el.memberModal.addEventListener("click", event => {
    if (event.target === el.memberModal) {
      closeModal();
    }
  });

  document.addEventListener("keydown", event => {
    if (!el.memberModal.classList.contains("open")) {
      return;
    }

    if (event.key === "Escape") {
      closeModal();
      return;
    }

    if (event.key === "Tab") {
      const buttons = [
        el.closeModalButton,
        el.modalCloseButton
      ];

      if (
        event.shiftKey &&
        document.activeElement === buttons[0]
      ) {
        event.preventDefault();
        buttons[1].focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === buttons[1]
      ) {
        event.preventDefault();
        buttons[0].focus();
      }
    }
  });

  window.addEventListener("pagehide", () => {
    request += 1;
    controller?.abort();

    clearTimeout(debounce);
    clear();
  });

  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      busy = false;
      signingOut = false;

      loadMembers();
    }
  });

  window.CardLeoAdminMembers = Object.freeze({
    version: 56,
    mode: "external-56",
    reload: loadMembers
  });

  loadMembers();
})();