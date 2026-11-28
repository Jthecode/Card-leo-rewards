/**
 * File 51 — assets/js/admin-founders.js
 *
 * Standalone read-only founder administration controller for File 46.
 *
 * File 50 already has its controller inline.
 * This file stays passive there, preserving its requests and handlers.
 * Creating this file requires no HTML edit.
 *
 * To choose this external controller instead:
 *
 * 1. Remove File 50's complete inline controller script block.
 * 2. Set body data-founders-controller="external".
 * 3. Add:
 *
 *    <script src="/assets/js/admin-founders.js" defer></script>
 *
 * Keep all File 50 element IDs and:
 *
 *    data-founders-page-version="50"
 *
 * Uses the existing admin sign-in token.
 * Server permissions remain authoritative.
 *
 * Never creates a member, releases a seat, charges a card,
 * or processes a payout.
 */

(function bootAdminFounders() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootAdminFounders,
      { once: true }
    );

    return;
  }

  // Preserve any existing founder controller.
  if (window.CardLeoAdminFounders) {
    return;
  }

  // File 50 already contains a working inline controller.
  // Do not set CardLeoAdminFounders here because File 50
  // uses that property as its initialization guard.
  if (
    document.body?.dataset.foundersPageVersion === "50" &&
    document.body.dataset.foundersController !== "external"
  ) {
    return;
  }

  const VERSION = 51;

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const STATES = {
    AL: "Alabama",
    AK: "Alaska",
    AZ: "Arizona",
    AR: "Arkansas",
    CA: "California",
    CO: "Colorado",
    CT: "Connecticut",
    DE: "Delaware",
    FL: "Florida",
    GA: "Georgia",
    HI: "Hawaii",
    ID: "Idaho",
    IL: "Illinois",
    IN: "Indiana",
    IA: "Iowa",
    KS: "Kansas",
    KY: "Kentucky",
    LA: "Louisiana",
    ME: "Maine",
    MD: "Maryland",
    MA: "Massachusetts",
    MI: "Michigan",
    MN: "Minnesota",
    MS: "Mississippi",
    MO: "Missouri",
    MT: "Montana",
    NE: "Nebraska",
    NV: "Nevada",
    NH: "New Hampshire",
    NJ: "New Jersey",
    NM: "New Mexico",
    NY: "New York",
    NC: "North Carolina",
    ND: "North Dakota",
    OH: "Ohio",
    OK: "Oklahoma",
    OR: "Oregon",
    PA: "Pennsylvania",
    RI: "Rhode Island",
    SC: "South Carolina",
    SD: "South Dakota",
    TN: "Tennessee",
    TX: "Texas",
    UT: "Utah",
    VT: "Vermont",
    VA: "Virginia",
    WA: "Washington",
    WV: "West Virginia",
    WI: "Wisconsin",
    WY: "Wyoming",
  };

  const $ = (id) =>
    document.getElementById(id);

  const ids = [
    "notice",
    "login-help",
    "paid-seats",
    "reserved-seats",
    "available-seats",
    "checked-at",
    "refresh",
    "filters",
    "view",
    "state",
    "status",
    "limit",
    "member-id",
    "reset",
    "records",
    "table-caption",
    "rows",
    "page-label",
    "previous",
    "next",
    "states",
    "detail",
    "close-detail",
    "detail-fields",
  ];

  const el = Object.fromEntries(
    ids.map((id) => [id, $(id)])
  );

  // This script may be included in a shared asset bundle.
  // An unrelated page must not initiate founder API requests.
  if (
    Object.values(el).some(
      (element) => !element
    )
  ) {
    return;
  }

  let request = 0;
  let controller = null;
  let busy = false;
  let payload = null;

  let cursor = null;
  let history = [];
  let activeFilters = null;
  let returnFocus = null;

  const text = (value) =>
    typeof value === "string" ? value : "";

  const label = (value) =>
    text(value)
      .replace(/[_-]+/g, " ")
      .replace(
        /\b\w/g,
        (character) => character.toUpperCase()
      );

  const date = (value) =>
    value && Number.isFinite(Date.parse(value))
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value)) + " ET"
      : "Not verified";

  const count = (value) =>
    new Intl.NumberFormat("en-US").format(value);

  function node(tag, content, className) {
    const element =
      document.createElement(tag);

    if (content != null) {
      element.textContent =
        String(content);
    }

    if (className) {
      element.className =
        className;
    }

    return element;
  }

  function notice(message, error = false) {
    el.notice.textContent =
      message;

    el.notice.className =
      "notice" + (error ? " error" : "");
  }

  function token() {
    for (
      const name of [
        "sessionStorage",
        "localStorage",
      ]
    ) {
      try {
        const value =
          window[name].getItem(
            "cardleo_admin_access_token"
          );

        if (
          typeof value === "string" &&
          value.trim() &&
          value.length <= 10000
        ) {
          return value.trim();
        }
      } catch {
        // Try the other supported storage location.
      }
    }

    return "";
  }

  function controls() {
    el.records.setAttribute(
      "aria-busy",
      String(busy)
    );

    for (
      const control of
      el.filters.querySelectorAll(
        "input,select,button"
      )
    ) {
      control.disabled = busy;
    }

    el.refresh.disabled =
      busy;

    el.previous.disabled =
      busy || !history.length || !payload;

    el.next.disabled =
      busy || !payload?.pagination.hasMore;

    for (
      const button of
      el.states.querySelectorAll("button")
    ) {
      button.disabled = busy;
    }
  }

  function empty(message) {
    const row =
      node("tr");

    const cell =
      node("td", message, "empty");

    cell.colSpan = 6;

    row.append(cell);

    el.rows.replaceChildren(row);
  }

  function clear() {
    payload = null;

    empty(
      "No verified founder records are displayed."
    );

    el["paid-seats"].textContent = "—";
    el["reserved-seats"].textContent = "—";
    el["available-seats"].textContent = "—";

    el["checked-at"].textContent =
      "No verified records loaded.";

    el["page-label"].textContent =
      "No page loaded.";

    el.states.replaceChildren(
      node(
        "p",
        "Availability has not been verified.",
        "muted"
      )
    );

    if (el.detail.open) {
      el.detail.close();
    }

    el["detail-fields"].replaceChildren();
  }

  function populateStatuses() {
    const statuses =
      el.view.value === "memberships"
        ? [
            "active",
            "suspended",
            "revoked",
          ]
        : [
            "held",
            "checkout_created",
            "payment_pending",
            "paid",
            "expired",
            "failed",
          ];

    el.status.replaceChildren(
      new Option("All statuses", ""),

      ...statuses.map(
        (value) =>
          new Option(label(value), value)
      )
    );
  }

  function filters() {
    const memberId =
      el["member-id"].value
        .trim()
        .toLowerCase();

    if (
      memberId &&
      !UUID.test(memberId)
    ) {
      throw new Error(
        "Enter a valid member UUID or leave the member ID empty."
      );
    }

    return {
      view:
        el.view.value,

      state:
        el.state.value || null,

      status:
        el.status.value || null,

      memberId:
        memberId || null,

      limit:
        Number(el.limit.value),
    };
  }

  function validate(data, expected) {
    if (
      !data ||
      typeof data.requiresReview !== "boolean" ||
      !Number.isFinite(Date.parse(data.checkedAt)) ||
      data.ok !== true ||
      data.success !== true ||
      data.ledgerSource !== "clr" ||
      data.readOnly !== true ||
      !Array.isArray(data.rows) ||
      data.rows.length > expected.limit
    ) {
      throw new Error(
        "The founder response could not be verified."
      );
    }

    if (
      !data.filters ||
      Object.keys(expected).some(
        (key) =>
          data.filters[key] !== expected[key]
      ) ||
      data.filters.after !== cursor
    ) {
      throw new Error(
        "The response does not match the requested filters."
      );
    }

    const p = data.pagination;
    const c = data.capacity;

    if (
      !p ||
      p.limit !== expected.limit ||
      typeof p.hasMore !== "boolean" ||
      (
        p.hasMore
          ? !UUID.test(p.nextCursor || "")
          : p.nextCursor !== null
      )
    ) {
      throw new Error(
        "Pagination could not be verified."
      );
    }

    if (
      !c ||
      c.maximumSeats !== 5000 ||
      !Array.isArray(c.states) ||
      c.states.length !== 50 ||
      c.basis !==
        "occupied_reservations_not_active_entitlements"
    ) {
      throw new Error(
        "Seat capacity could not be verified."
      );
    }

    const seen = new Set();

    let paid = 0;
    let reserved = 0;
    let available = 0;

    for (const state of c.states) {
      if (
        !Object.hasOwn(STATES, state.stateCode) ||
        seen.has(state.stateCode) ||
        state.maximumFounders !== 100 ||
        ![
          state.paidSeats,
          state.reservedSeats,
          state.availableSpots,
        ].every(
          (value) =>
            Number.isInteger(value) &&
            value >= 0 &&
            value <= 100
        ) ||
        state.paidSeats +
          state.reservedSeats +
          state.availableSpots !==
          100
      ) {
        throw new Error(
          "State seat counts could not be verified."
        );
      }

      seen.add(state.stateCode);

      paid += state.paidSeats;
      reserved += state.reservedSeats;
      available += state.availableSpots;
    }

    if (
      paid !== c.paidSeats ||
      reserved !== c.reservedSeats ||
      available !== c.availableSpots
    ) {
      throw new Error(
        "Total seat counts could not be verified."
      );
    }

    const rowIds = new Set();

    for (const row of data.rows) {
      if (
        !UUID.test(row.id || "") ||
        !UUID.test(row.memberId || "") ||
        rowIds.has(row.id) ||
        !Object.hasOwn(STATES, row.stateCode) ||
        !Number.isInteger(row.seatNumber) ||
        row.seatNumber < 1 ||
        row.seatNumber > 100 ||
        row.member?.id !== row.memberId ||
        ![
          "verified_lifetime_founder",
          "review_required",
          "unavailable",
        ].includes(row.verification) ||
        typeof row.requiresReview !== "boolean"
      ) {
        throw new Error(
          "A founder record could not be verified."
        );
      }

      rowIds.add(row.id);

      if (
        expected.view === "memberships" &&
        row.id !== row.memberId
      ) {
        throw new Error(
          "The membership identity could not be verified."
        );
      }

      const status =
        expected.view === "memberships"
          ? row.membershipStatus
          : row.reservationStatus;

      const statuses =
        expected.view === "memberships"
          ? [
              "active",
              "suspended",
              "revoked",
            ]
          : [
              "held",
              "checkout_created",
              "payment_pending",
              "paid",
              "expired",
              "failed",
            ];

      if (
        !statuses.includes(status) ||
        (
          expected.state &&
          row.stateCode !== expected.state
        ) ||
        (
          expected.status &&
          status !== expected.status
        ) ||
        (
          expected.memberId &&
          row.memberId !== expected.memberId
        )
      ) {
        throw new Error(
          "A record does not match the selected filters."
        );
      }

      if (
        row.access !== null &&
        (
          !row.access ||
          [
            "benefitsActive",
            "recruitingAllowed",
            "lifetimeFounderVerified",
          ].some(
            (key) =>
              typeof row.access[key] !== "boolean"
          ) ||
          row.access.payoutEligibilityVerified !== false
        )
      ) {
        throw new Error(
          "Access verification could not be read."
        );
      }

      if (
        row.access?.benefitsActive === true &&
        row.verification !== "verified_lifetime_founder"
      ) {
        throw new Error(
          "Benefits eligibility could not be verified."
        );
      }

      if (
        row.verification ===
          "verified_lifetime_founder" &&
        (
          row.access?.lifetimeFounderVerified !== true ||
          row.access.monthlyChargeCents !== 0 ||
          row.requiresReview !== false
        )
      ) {
        throw new Error(
          "Lifetime membership could not be verified."
        );
      }
    }

    if (
      p.hasMore &&
      (
        !data.rows.length ||
        p.nextCursor !== data.rows.at(-1).id
      )
    ) {
      throw new Error(
        "The next page could not be verified."
      );
    }

    return data;
  }

  function showDetail(row, button) {
    returnFocus = button;

    const values = {
      "Member":
        [
          row.member?.firstName,
          row.member?.lastName,
        ]
          .filter(Boolean)
          .join(" ") ||
        "Identity unavailable",

      "Email":
        row.member?.email || "Not verified",

      "Member ID":
        row.memberId,

      "State":
        `${STATES[row.stateCode]} (${row.stateCode})`,

      "Seat":
        `${row.seatNumber} of 100`,

      "Recorded status":
        label(
          row.membershipStatus ||
          row.reservationStatus
        ),

      "Verification":
        label(row.verification),

      "Benefits":
        row.access
          ? row.access.benefitsActive
            ? "Active"
            : "Inactive"
          : "Not verified",

      "Recruiting":
        row.access
          ? row.access.recruitingAllowed
            ? "Allowed"
            : "Not currently eligible"
          : "Not verified",

      "Monthly founder charge":
        row.access?.monthlyChargeCents === 0
          ? "$0 — lifetime founder verified"
          : "Not verified",

      "Created":
        date(row.createdAt),

      "Activated":
        date(row.activatedAt),

      "Paid":
        date(row.paidAt),

      "Reservation expires":
        date(row.expiresAt),

      "Reservation ID":
        row.reservationId ||
        (
          activeFilters.view === "reservations"
            ? row.id
            : "Not available"
        ),

      "Payment record ID":
        row.paymentId || "Not available",

      "Payout approval":
        "Not verified by this page",
    };

    el["detail-fields"].replaceChildren(
      ...Object.entries(values).flatMap(
        ([key, value]) => [
          node("dt", key),
          node("dd", value),
        ]
      )
    );

    el.detail.showModal();

    el["close-detail"].focus();
  }

  function render(data) {
    el["paid-seats"].textContent =
      count(data.capacity.paidSeats);

    el["reserved-seats"].textContent =
      count(data.capacity.reservedSeats);

    el["available-seats"].textContent =
      count(data.capacity.availableSpots);

    el["checked-at"].textContent =
      `Checked ${date(data.checkedAt)}. ` +
      "Counts and access checks are independent reads.";

    el["table-caption"].textContent =
      activeFilters.view === "memberships"
        ? "Founder membership records. Recorded status and fresh access verification are shown separately."
        : "Founder reservations. Paid and pending seats remain occupied until the verified workflow changes them.";

    const rows = data.rows.map((row) => {
      const tr = node("tr");

      const identity = node("td");

      identity.append(
        node(
          "strong",
          [
            row.member?.firstName,
            row.member?.lastName,
          ]
            .filter(Boolean)
            .join(" ") ||
            "Identity unavailable"
        ),

        node(
          "small",
          row.member?.email ||
            "Email not verified"
        ),

        node(
          "small",
          row.memberId
        )
      );

      const state = node("td");

      state.append(
        node(
          "strong",
          row.stateCode
        ),

        node(
          "small",
          `Seat ${row.seatNumber} of 100`
        )
      );

      const recorded = node(
        "td",
        label(
          row.membershipStatus ||
          row.reservationStatus
        )
      );

      const verification = node("td");

      verification.append(
        node(
          "span",

          row.verification ===
            "verified_lifetime_founder"
            ? "Lifetime verified"
            : row.verification === "unavailable"
              ? "Unavailable"
              : "Review required",

          "badge " +
            (
              row.verification ===
                "verified_lifetime_founder"
                ? "verified"
                : "review"
            )
        )
      );

      const benefits = node(
        "td",

        row.access
          ? row.access.benefitsActive
            ? "Active"
            : "Inactive"
          : "Not verified"
      );

      const action = node("td");

      const button = node(
        "button",
        "View details",
        "button"
      );

      button.type = "button";

      button.addEventListener(
        "click",
        () => showDetail(row, button)
      );

      action.append(button);

      tr.append(
        identity,
        state,
        recorded,
        verification,
        benefits,
        action
      );

      return tr;
    });

    if (rows.length) {
      el.rows.replaceChildren(
        ...rows
      );
    } else {
      empty(
        "No records match these filters."
      );
    }

    el["page-label"].textContent =
      `Page ${history.length + 1} · ` +
      `${data.rows.length} records on this page` +
      (
        data.pagination.hasMore
          ? " · more available"
          : ""
      );

    el.states.replaceChildren(
      ...[...data.capacity.states]
        .sort(
          (a, b) =>
            STATES[a.stateCode].localeCompare(
              STATES[b.stateCode]
            )
        )
        .map((state) => {
          const button = node(
            "button",
            null,
            "state"
          );

          button.type = "button";

          button.setAttribute(
            "aria-pressed",
            String(
              activeFilters.state ===
                state.stateCode
            )
          );

          button.append(
            node(
              "strong",
              STATES[state.stateCode]
            ),

            node(
              "span",
              `${state.availableSpots} available / 100`
            ),

            node(
              "span",
              `${state.paidSeats} paid · ` +
              `${state.reservedSeats} reserved`
            )
          );

          button.addEventListener(
            "click",
            () => {
              el.state.value =
                state.stateCode;

              start();
            }
          );

          return button;
        })
    );
  }

  async function load() {
    const serial = ++request;

    controller?.abort();

    controller =
      new AbortController();

    const activeController =
      controller;

    const signal =
      activeController.signal;

    busy = true;

    clear();

    empty(
      "Loading verified records…"
    );

    el["login-help"].hidden =
      true;

    notice(
      "Verifying administrator access and founder records…"
    );

    controls();

    let timer;

    try {
      const accessToken =
        token();

      if (!accessToken) {
        el["login-help"].hidden =
          false;

        throw new Error(
          "Sign in with your administrator account to load founder records."
        );
      }

      const params =
        new URLSearchParams();

      for (
        const [key, value] of
        Object.entries(activeFilters)
      ) {
        if (value !== null) {
          params.set(
            key,
            String(value)
          );
        }
      }

      if (cursor) {
        params.set(
          "after",
          cursor
        );
      }

      timer = setTimeout(
        () =>
          activeController.abort(),
        30000
      );

      const response = await fetch(
        `/api/admin/founders?${params}`,

        {
          method:
            "GET",

          headers: {
            Authorization:
              `Bearer ${accessToken}`,

            Accept:
              "application/json",
          },

          credentials:
            "omit",

          cache:
            "no-store",

          redirect:
            "error",

          signal,
        }
      );

      if (serial !== request) {
        return;
      }

      if (response.status === 401) {
        el["login-help"].hidden =
          false;

        throw new Error(
          "Your administrator session needs sign-in. No founder records were loaded."
        );
      }

      if (response.status === 403) {
        throw new Error(
          "This account needs both member-management and rewards-management permissions."
        );
      }

      if (response.status === 429) {
        throw new Error(
          "Too many requests. Wait briefly, then refresh."
        );
      }

      if (!response.ok) {
        throw new Error(
          "Founder records are unavailable. Try refreshing shortly."
        );
      }

      const data =
        await response.json();

      if (serial !== request) {
        return;
      }

      payload = validate(
        data,
        activeFilters
      );

      render(payload);

      notice(
        payload.requiresReview
          ? "Records loaded. Some memberships or reservations require review; recorded status alone does not grant access."
          : "Founder records verified. Seat counts do not represent current revenue or payout approval."
      );
    } catch (error) {
      if (serial !== request) {
        return;
      }

      clear();

      empty(
        "Records could not be loaded. No zero balances or memberships have been assumed."
      );

      notice(
        error.name === "AbortError"
          ? "The request timed out. Refresh to try again."
          : error.message ||
            "Founder records could not be verified.",

        true
      );
    } finally {
      clearTimeout(timer);

      if (serial === request) {
        busy = false;

        controls();
      }
    }
  }

  function start() {
    if (busy) {
      return;
    }

    try {
      activeFilters =
        filters();

      cursor = null;
      history = [];

      load();
    } catch (error) {
      notice(
        error.message,
        true
      );
    }
  }

  for (
    const [code, name] of
    Object.entries(STATES).sort(
      (a, b) =>
        a[1].localeCompare(b[1])
    )
  ) {
    el.state.add(
      new Option(name, code)
    );
  }

  populateStatuses();

  el.view.addEventListener(
    "change",
    populateStatuses
  );

  el.filters.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();

      start();
    }
  );

  el.reset.addEventListener(
    "click",
    () => {
      el.filters.reset();

      populateStatuses();

      start();
    }
  );

  el.refresh.addEventListener(
    "click",
    () => {
      if (!busy) {
        start();
      }
    }
  );

  el.next.addEventListener(
    "click",
    () => {
      if (
        busy ||
        !payload?.pagination.hasMore
      ) {
        return;
      }

      history.push(cursor);

      cursor =
        payload.pagination.nextCursor;

      load();
    }
  );

  el.previous.addEventListener(
    "click",
    () => {
      if (
        busy ||
        !history.length ||
        !payload
      ) {
        return;
      }

      cursor =
        history.pop();

      load();
    }
  );

  el["close-detail"].addEventListener(
    "click",
    () => el.detail.close()
  );

  el.detail.addEventListener(
    "close",
    () => {
      if (
        returnFocus?.isConnected
      ) {
        returnFocus.focus();
      }
    }
  );

  window.addEventListener(
    "pagehide",
    () => {
      request += 1;

      controller?.abort();

      clear();
    }
  );

  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) {
        busy = false;

        start();
      }
    }
  );

  window.CardLeoAdminFounders =
    Object.freeze({
      version:
        VERSION,

      mode:
        "external-51",

      reload: () => {
        if (!busy) {
          start();
        }
      },
    });

  start();
})();