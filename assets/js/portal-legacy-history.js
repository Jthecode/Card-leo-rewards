// assets/js/portal-legacy-history.js
//
// ==========================================================
// CARD LEO REWARDS
// FILE 75 — HISTORICAL EARNINGS CONTROLLER
// ==========================================================

(() => {
  "use strict";

  const CONFIG = Object.freeze({
    endpoint: "/api/portal/legacy-history",
    timeoutMs: 12000,
    maximumReferralRecords: 200,
    currency: "USD",
    locale: "en-US",
  });

  /* ========================================================
     INITIALIZE HISTORICAL EARNINGS
  ======================================================== */

  function boot() {
    const panel = document.getElementById(
      "legacyHistoryPanel"
    );

    if (!panel || panel.dataset.bound === "true") {
      return;
    }

    panel.dataset.bound = "true";

    Object.assign(panel.style, {
      border: "1px solid #76602d",
      borderRadius: "18px",
      padding: "22px",
      margin: "0 0 24px",
      background: "#14120d",
      color: "#f7f2e7",
    });

    /* ======================================================
       HISTORICAL DISPLAY ELEMENTS
    ====================================================== */

    const historicalFields = Object.freeze([
      {
        elementId: "legacyHistoricalTotal",
        field: "totalCents",
        anchors: ["totalEarned", "lifetimeRewardsEarned"],
      },
      {
        elementId: "legacyHistoricalDirect",
        field: "directCents",
        anchors: ["directEarnings"],
      },
      {
        elementId: "legacyHistoricalTeam",
        field: "teamCents",
        anchors: ["teamEarnings"],
      },
      {
        elementId: "legacyHistoricalBalance",
        field: "storedRewardBalanceCents",
        anchors: ["currentBalance"],
      },
      {
        elementId: "legacyHistoricalReferralTotal",
        field: "totalCents",
        anchors: ["leaderboardTotal"],
      },
    ]);

    let controller = null;
    let serial = 0;

    /* ======================================================
       MONEY FORMATTING
    ====================================================== */

    const currencyFormatter = new Intl.NumberFormat(
      CONFIG.locale,
      {
        style: "currency",
        currency: CONFIG.currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }
    );

    function isValidMoney(value) {
      return (
        Number.isSafeInteger(value) &&
        value >= 0
      );
    }

    function money(value) {
      if (!isValidMoney(value)) {
        return "Not recorded";
      }

      return currencyFormatter.format(value / 100);
    }

    /* ======================================================
       UPDATE HISTORICAL DASHBOARD VALUES
    ====================================================== */

    function updateHistoricalFields(earnings = null) {
      for (const {
        elementId,
        field,
        anchors,
      } of historicalFields) {
        const amount = earnings?.[field];
        const visible =
          isValidMoney(amount) &&
          amount > 0;

        let element = document.getElementById(elementId);

        // Older portal pages may lack an explicit placeholder.
        // Create one beside the corresponding current total.
        if (!element && visible) {
          const anchor = anchors
            .map((id) => document.getElementById(id))
            .find(Boolean);

          if (!anchor) {
            continue;
          }

          element = document.createElement("small");
          element.id = elementId;
          element.setAttribute("aria-live", "polite");
          anchor.after(element);
        }

        if (!element) {
          continue;
        }

        element.hidden = !visible;
        element.textContent = visible
          ? "Historical: " + money(amount)
          : "";

        Object.assign(element.style, {
          color: "#edc86c",
          fontSize: "0.8rem",
          fontWeight: "600",
          display: visible ? "block" : "none",
          marginTop: "6px",
        });
      }
    }

    /* ======================================================
       SAFE DOM ELEMENT CREATION
    ====================================================== */

    function append(tag, text) {
      const node = document.createElement(tag);

      node.textContent = text;

      panel.append(node);

      return node;
    }

    /* ======================================================
       RESET HISTORICAL DISPLAY
    ====================================================== */

    function reset() {
      serial += 1;

      if (controller) {
        controller.abort();
      }

      panel.replaceChildren();

      panel.hidden = true;

      updateHistoricalFields();
    }

    /* ======================================================
       VALIDATE API RESPONSE
    ====================================================== */

    function validatePayload(result) {
      const data = result?.data;

      if (
        result?.success !== true ||
        data?.source !== "legacy_signup_records" ||
        data.historicalOnly !== true ||
        data.financialAuthority !== false ||
        data.mergedIntoCurrentLedger !== false ||
        data.payoutEligible !== null ||
        data.providerFundingVerified !== false ||
        data.earnings?.payableCents !== null ||
        !["AVAILABLE", "UNAVAILABLE"].includes(
          data.referrals?.status
        ) ||
        !Array.isArray(data.referrals.records)
      ) {
        throw new Error(
          "Historical earnings response is invalid."
        );
      }

      const earnings = data.earnings;
      const referrals = data.referrals;

      const amountFields = [
        "directCents",
        "teamCents",
        "totalCents",
        "storedRewardBalanceCents",
        "storedAllowanceBalanceCents",
      ];

      for (const field of amountFields) {
        const value = earnings[field];

        if (
          value !== null &&
          !isValidMoney(value)
        ) {
          throw new Error(
            "Historical earnings amount is invalid."
          );
        }
      }

      if (
        referrals.status === "AVAILABLE" &&
        (
          !Number.isSafeInteger(referrals.count) ||
          referrals.count < 0 ||
          referrals.count < referrals.records.length
        )
      ) {
        throw new Error(
          "Historical referral count is invalid."
        );
      }

      return data;
    }

    /* ======================================================
       DETERMINE WHETHER HISTORY EXISTS
    ====================================================== */

    function hasHistoricalData(earnings, referrals) {
      const amounts = [
        earnings.directCents,
        earnings.teamCents,
        earnings.totalCents,
        earnings.storedRewardBalanceCents,
        earnings.storedAllowanceBalanceCents,
      ];

      const hasEarnings = amounts.some(
        (value) =>
          isValidMoney(value) &&
          value > 0
      );

      const hasReferrals =
        referrals.status === "AVAILABLE" &&
        referrals.count > 0;

      const historyUnavailable =
        referrals.status === "UNAVAILABLE";

      return (
        hasEarnings ||
        hasReferrals ||
        historyUnavailable
      );
    }

    /* ======================================================
       RENDER HISTORICAL EARNINGS PANEL
    ====================================================== */

    function renderEarnings(earnings) {
      const heading = append(
        "h2",
        "Your Historical Earnings & Referrals"
      );

      heading.style.color = "#edc86c";
      heading.style.marginBottom = "14px";

      append(
        "p",
        "Stored historical earnings: " +
          money(earnings.totalCents) +
          " · Direct: " +
          money(earnings.directCents) +
          " · Team: " +
          money(earnings.teamCents)
      );

      if (earnings.breakdownConsistent !== true) {
        const notice = append(
          "p",
          "The stored earnings breakdown needs review."
        );

        notice.style.color = "#edc86c";
      }
    }

    /* ======================================================
       RENDER HISTORICAL REFERRAL RECORDS
    ====================================================== */

    function renderReferrals(referrals) {
      if (referrals.status === "UNAVAILABLE") {
        append(
          "p",
          "Historical referral links are currently " +
            "unavailable. Please check your current " +
            "referral tower for restored relationships."
        );

        return;
      }

      append(
        "p",
        "Historical email-matched signup links: " +
          referrals.count +
          ". These may overlap referrals in the " +
          "current system."
      );

      if (!referrals.records.length) {
        return;
      }

      const list = append("ul", "");

      list.style.paddingLeft = "20px";
      list.style.marginTop = "12px";

      const records = referrals.records.slice(
        0,
        CONFIG.maximumReferralRecords
      );

      for (const row of records) {
        const item = document.createElement("li");

        const name = String(
          row?.name || "Member"
        ).slice(0, 200);

        const accountStatus = String(
          row?.accountStatus || "Not recorded"
        ).slice(0, 60);

        const paymentStatus = String(
          row?.paymentStatus || "Not recorded"
        ).slice(0, 60);

        item.textContent =
          name +
          " — Account: " +
          accountStatus +
          "; Payment record: " +
          paymentStatus;

        item.style.marginBottom = "8px";

        list.append(item);
      }

      if (referrals.recordsTruncated === true) {
        append(
          "p",
          "Showing the first " +
            CONFIG.maximumReferralRecords +
            " historical signup links."
        );
      }
    }

    /* ======================================================
       RENDER COMPLETE HISTORICAL DATA
    ====================================================== */

    function render(data) {
      const earnings = data.earnings;
      const referrals = data.referrals;

      if (!hasHistoricalData(earnings, referrals)) {
        return;
      }

      updateHistoricalFields(earnings);

      panel.hidden = false;

      renderEarnings(earnings);

      renderReferrals(referrals);

      const notice = append(
        "p",
        "These saved records have not been added " +
          "to your current balance, payout amount " +
          "or qualifying recruit count. Historical " +
          "earnings require reconciliation before payment."
      );

      notice.style.color = "#bdb5a4";
      notice.style.fontSize = "0.85rem";
      notice.style.lineHeight = "1.6";
      notice.style.marginTop = "14px";
    }

    /* ======================================================
       RENDER LOADING ERROR
    ====================================================== */

    function renderError() {
      updateHistoricalFields();

      panel.replaceChildren();

      panel.hidden = false;

      const heading = append(
        "h2",
        "Historical Records Unavailable"
      );

      heading.style.color = "#edc86c";

      append(
        "p",
        "Your historical earnings and referral " +
          "records could not be loaded. Refresh " +
          "to try again; no balance changes were made."
      );
    }

    /* ======================================================
       LOAD HISTORICAL EARNINGS FROM FILE 74
    ====================================================== */

    async function load() {
      reset();

      if (document.hidden) {
        return;
      }

      const run = serial;

      const requestController =
        new AbortController();

      controller = requestController;

      const timer = setTimeout(() => {
        requestController.abort();
      }, CONFIG.timeoutMs);

      try {
        const response = await fetch(
          CONFIG.endpoint,
          {
            method: "GET",

            credentials: "same-origin",

            cache: "no-store",

            redirect: "error",

            headers: {
              Accept: "application/json",
            },

            signal: requestController.signal,
          }
        );

        if (
          !response.ok ||
          !(
            response.headers.get("content-type") ||
            ""
          ).includes("application/json")
        ) {
          throw new Error(
            "Unable to load historical earnings."
          );
        }

        const result = await response.json();

        /*
         * Ignore responses from requests that were
         * replaced by a newer refresh or logout.
         */

        if (run !== serial) {
          return;
        }

        const data = validatePayload(result);

        render(data);
      } catch {
        if (run !== serial) {
          return;
        }

        renderError();
      } finally {
        clearTimeout(timer);

        if (controller === requestController) {
          controller = null;
        }
      }
    }

    /* ======================================================
       REFRESH BUTTONS
    ====================================================== */

    const refreshButtons = [
      "refreshDashboardButton",
      "refreshRewardsButton",
    ];

    for (const id of refreshButtons) {
      document
        .getElementById(id)
        ?.addEventListener("click", load);
    }

    /* ======================================================
       MEMBER LOGOUT
    ====================================================== */

    document
      .getElementById("logoutButton")
      ?.addEventListener("click", reset);

    /* ======================================================
       AUTHENTICATION EVENTS
    ====================================================== */

    window.addEventListener(
      "cardleo:auth-ready",
      load
    );

    window.addEventListener(
      "cardleo:auth-failed",
      reset
    );

    /* ======================================================
       BROWSER NAVIGATION
    ====================================================== */

    window.addEventListener(
      "pagehide",
      reset
    );

    window.addEventListener(
      "pageshow",
      (event) => {
        if (event.persisted) {
          load();
        }
      }
    );

    /* ======================================================
       TAB VISIBILITY
    ====================================================== */

    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) {
          reset();
        } else {
          load();
        }
      }
    );

    /* ======================================================
       INITIAL LOAD
    ====================================================== */

    load();
  }

  /* ========================================================
     DOM READY
  ======================================================== */

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      boot,
      {
        once: true,
      }
    );
  } else {
    boot();
  }
})();