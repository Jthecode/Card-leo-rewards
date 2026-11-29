// assets/js/portal-referral-tower.js
// File 86: verified referral tower, recorded rewards, and historical earnings.

(function bootReferralTower() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootReferralTower,
      { once: true }
    );
    return;
  }

  if (window.CardLeoReferralTower?.version === "86") return;

  // Files 34 and 85 control the dashboard tower.
  // This controller preserves the original data-referral-* widget.
  const dashboardOwnsTower =
    document.body.dataset.dashboardVersion === "34" ||
    window.CardLeoDashboard?.mode === "external";

  if (
    (
      dashboardOwnsTower &&
      document.body.dataset.referralTowerController !== "external"
    ) ||
    !document.querySelector("[data-referral-tower-floors]")
  ) {
    window.CardLeoReferralTower = Object.freeze({
      version: "86",
      mode: dashboardOwnsTower
        ? "dashboard-owned"
        : "no-widget",

      init: async () => false,
      reload: async () => false,

      getState: () => ({
        loading: false,
        payload: null,
      }),
    });

    return;
  }

  const CONFIG = Object.freeze({
    endpoint: "/api/portal/referral-tower",
    meEndpoint: "/api/auth/me",
    loginPage: "/login.html",
    unauthorizedPage: "/unauthorized.html",
    maxFloors: 12,
  });

  const state = {
    loading: false,
    payload: null,
  };

  let member = null;
  let entitlements = null;
  let sessionVerified = false;
  let loadingPromise = null;
  let initialized = false;
  let eventsBound = false;
  let copying = false;
  let redirecting = false;

  const verifiedPayloads = new WeakSet();

  const entitlementKeys = [
    "membershipType",
    "membershipActive",
    "canAccessPortal",
    "canUseBenefits",
    "canRecruit",
    "isLifetimeFounder",
    "requiresMonthlyPayment",
    "founderState",
    "founderSeatNumber",
  ];

  function isObject(value) {
    return (
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function normalizeText(value, fallback = "") {
    const text = String(value ?? "").trim();
    return text || fallback;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function recordedAmount(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      !Number.isSafeInteger(Math.round(value * 100)) ||
      Math.abs(value * 100 - Math.round(value * 100)) >
        0.000001
    ) {
      throw new Error(
        "Reward information could not be verified."
      );
    }

    return value;
  }

  function money(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value)
    ) {
      return "—";
    }

    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(value);
  }

  function count(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(
        "Referral counts could not be verified."
      );
    }

    return value;
  }

  function unwrap(payload) {
    if (!isObject(payload)) return {};

    return isObject(payload.data)
      ? payload.data
      : payload;
  }

  async function fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      25000
    );

    try {
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,

        headers: {
          Accept: "application/json",
        },
      });

      const payload = await response
        .json()
        .catch(() => null);

      if (
        !response.ok ||
        !isObject(payload) ||
        payload.ok === false ||
        payload.success === false
      ) {
        const error = new Error(
          "Referral information could not be verified. Please refresh."
        );

        error.status = response.status;
        throw error;
      }

      return unwrap(payload);
    } finally {
      clearTimeout(timer);
    }
  }

  function readEntitlements(data) {
    const e =
      data?.entitlements ||
      data?.member?.entitlements;

    if (
      !e ||
      !["regular", "founder"].includes(
        e.membershipType
      ) ||
      [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "canRecruit",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some((key) => typeof e[key] !== "boolean")
    ) {
      throw new Error(
        "Membership verification is unavailable."
      );
    }

    if (
      e.membershipType === "regular" &&
      (
        e.isLifetimeFounder ||
        !e.requiresMonthlyPayment
      )
    ) {
      throw new Error(
        "Membership verification is unavailable."
      );
    }

    if (
      e.membershipType === "founder" &&
      (
        e.requiresMonthlyPayment ||
        (
          e.membershipActive &&
          (
            !e.isLifetimeFounder ||
            !/^[A-Z]{2}$/.test(e.founderState || "") ||
            !Number.isInteger(e.founderSeatNumber) ||
            e.founderSeatNumber < 1 ||
            e.founderSeatNumber > 100
          )
        )
      )
    ) {
      throw new Error(
        "Founder membership could not be verified."
      );
    }

    return { ...e };
  }

  async function loadSession() {
    const data = await fetchJson(CONFIG.meEndpoint);

    const ownMember =
      data.member ||
      data.profile ||
      data.user;

    if (!ownMember?.id) {
      throw new Error(
        "Membership identity could not be verified."
      );
    }

    const e = readEntitlements(data);

    if (
      data.authenticated !== true &&
      data.requiresPayment !== true &&
      data.requires_payment !== true &&
      e.membershipType !== "founder"
    ) {
      throw new Error(
        "Membership identity could not be verified."
      );
    }

    member = {
      id: ownMember.id,

      referralCode: normalizeText(
        ownMember.referral_code ||
        ownMember.referralCode
      ),
    };

    entitlements = e;
    sessionVerified = true;

    return (
      e.membershipActive &&
      e.canAccessPortal &&
      e.canRecruit
    );
  }

  async function redirectIfSessionEnded() {
    if (redirecting) return;

    let ended = false;

    try {
      const data = await fetchJson(
        CONFIG.meEndpoint
      );

      ended =
        data.authenticated === false &&
        data.requiresPayment !== true &&
        data.requires_payment !== true &&
        (
          data.entitlements ||
          data.member?.entitlements
        )?.membershipType !== "founder";
    } catch (error) {
      ended = error.status === 401;
    }

    if (ended) {
      redirecting = true;

      window.location.replace(
        CONFIG.loginPage +
        "?next=" +
        encodeURIComponent(
          window.location.pathname +
          window.location.search
        )
      );
    }
  }

  function validatedReferralLink(payload) {
    const code = normalizeText(
      payload.member.referralCode
    );

    if (
      !code ||
      code !== member?.referralCode
    ) {
      return "";
    }

    try {
      const url = new URL(
        payload.member.referralLink
      );

      const allowedOrigins = new Set([
        new URL(window.location.href).origin,
        "https://cardleorewards.com",
        "https://www.cardleorewards.com",
      ]);

      if (
        url.protocol !== "https:" ||
        !allowedOrigins.has(url.origin) ||
        url.username ||
        url.password ||
        url.pathname !== "/signup.html" ||
        url.hash ||
        url.searchParams.getAll("ref").length !== 1 ||
        url.searchParams.get("ref") !== code ||
        [...url.searchParams.keys()].some(
          (key) => key !== "ref"
        )
      ) {
        return "";
      }

      return url.href;
    } catch {
      return "";
    }
  }

  function historicalBreakdown(row) {
    if (!isObject(row)) return null;

    try {
      const direct = recordedAmount(row.historicalDirectEarnings);
      const team = recordedAmount(row.historicalTeamEarnings);
      const total = recordedAmount(row.historicalTotalReferralEarnings);

      const directCents = Math.round(direct * 100);
      const teamCents = Math.round(team * 100);
      const totalCents = Math.round(total * 100);

      if (
        !Number.isSafeInteger(directCents + teamCents) ||
        directCents + teamCents !== totalCents
      ) return null;

      return { direct, team, total };
    } catch {
      return null;
    }
  }

  function normalizeHistoricalData(payload) {
    const opening = payload.summary?.historicalOpeningBalance;
    const own = historicalBreakdown(payload.summary);

    const validOwn =
      own &&
      opening?.status === "recorded" &&
      opening.memberId === payload.member.id &&
      opening.historicalOnly === true &&
      opening.mergedIntoCurrentLedger === false &&
      opening.payoutEligible === null &&
      opening.payableCents === null &&
      opening.currency === "USD" &&
      opening.directCents === Math.round(own.direct * 100) &&
      opening.teamCents === Math.round(own.team * 100) &&
      opening.totalCents === Math.round(own.total * 100) &&
      ["pending_review", "reconciled"].includes(opening.reconciliationStatus);

    const personal = validOwn
      ? { ...own, reconciliationStatus: opening.reconciliationStatus }
      : null;

    const result = {
      personal,
      personalStatus: personal ? "recorded" :
        opening?.status === "not_recorded" ? "not_recorded" : "unavailable",
      status: "unavailable",
      rows: [],
    };

    if (
      payload.historicalLeaderboardBasis !== "legacy_opening_balance_total" ||
      payload.historicalLeaderboardStatus !== "available" ||
      !Array.isArray(payload.historicalLeaderboard) ||
      payload.historicalLeaderboard.length > 10
    ) return result;

    const ranks = new Set();
    const rows = [];

    for (const row of payload.historicalLeaderboard) {
      const breakdown = historicalBreakdown(row);

      if (
        !breakdown ||
        row.historicalOnly !== true ||
        row.payoutEligible !== null ||
        !["pending_review", "reconciled"].includes(row.reconciliationStatus) ||
        !Number.isSafeInteger(row.rank) ||
        row.rank < 1 ||
        ranks.has(row.rank)
      ) return result;

      ranks.add(row.rank);
      rows.push({
        ...breakdown,
        rank: row.rank,
        name: normalizeText(row.referralName, "Member"),
        reconciliationStatus: row.reconciliationStatus,
      });
    }

    return {
      ...result,
      status: "available",
      rows: rows.sort((a, b) => a.rank - b.rank),
    };
  }

  function historyStatusLabel(status) {
    return status === "reconciled" ? "Reconciled" : "Pending review";
  }

  function renderHistoricalSummary(history) {
    const own = history?.personal;

    setText("[data-referral-historical-direct]", money(own?.direct));
    setText("[data-referral-historical-team]", money(own?.team));
    setText("[data-referral-historical-total]", money(own?.total));
    setText("[data-referral-historical-status]",
      own ? historyStatusLabel(own.reconciliationStatus) :
        history?.personalStatus === "not_recorded" ? "No saved opening balance" :
        "Historical earnings unavailable");
  }

  function historicalLeaderboardMarkup(history) {
    const personal = history?.personal;
    const personalMarkup = personal ? `
      <div class="tower-empty">
        <strong>Your historical referral earnings</strong><br>
        Direct: ${escapeHtml(money(personal.direct))} ·
        Team: ${escapeHtml(money(personal.team))} ·
        Total: ${escapeHtml(money(personal.total))}<br>
        ${escapeHtml(historyStatusLabel(personal.reconciliationStatus))}
      </div>` : "";

    const rows = history?.rows || [];
    const board = history?.status !== "available"
      ? '<div class="tower-empty">Historical leaderboard is temporarily unavailable.</div>'
      : rows.length ? rows.map(row => `
        <div class="leaderboard-row">
          <div class="leaderboard-rank">#${escapeHtml(row.rank)}</div>
          <div class="leaderboard-member">
            <strong>${escapeHtml(row.name)}</strong>
            <span>Direct: ${escapeHtml(money(row.direct))} · Team: ${escapeHtml(money(row.team))}</span>
            <span>${escapeHtml(historyStatusLabel(row.reconciliationStatus))}</span>
          </div>
          <div class="leaderboard-money">${escapeHtml(money(row.total))}</div>
        </div>`).join("")
      : '<div class="tower-empty">No historical earnings recorded.</div>';

    return `
      <section style="margin-top:18px" aria-label="Historical referral earnings">
        <div class="tower-empty">
          <strong>Historical Referral Earnings</strong><br>
          Saved earnings before the ledger transition.
        </div>
        ${personalMarkup}
        ${board}
      </section>`;
  }

  function validatePayload(payload) {
    const e = readEntitlements(payload);

    if (
      !sessionVerified ||
      payload.authenticated !== true ||
      payload.member?.id !== member?.id ||
      entitlementKeys.some(
        (key) => e[key] !== entitlements[key]
      ) ||
      payload.leaderboardBasis !==
        "recorded_direct_referral_awards"
    ) {
      throw new Error(
        "Referral ownership could not be verified."
      );
    }

    const s = payload.summary;

    if (
      !isObject(s) ||
      s.rewardBasis !== "per_verified_monthly_payment" ||
      s.approvalIsDisplayOnly !== true ||
      s.earningsIncludeHeldAwards !== true ||
      s.payoutVerificationRequired !== true
    ) {
      throw new Error(
        "Reward information could not be verified."
      );
    }

    if (
      count(s.totalReferrals) !==
      count(s.approvedReferrals) +
        count(s.pendingReferrals)
    ) {
      throw new Error(
        "Referral counts could not be verified."
      );
    }

    for (const key of [
      "earnedAmount",
      "pendingAmount",
      "teamEarnings",
      "totalRecruitmentBonusEarned",
    ]) {
      recordedAmount(s[key]);
    }

    if (s.pendingAmount > s.earnedAmount) {
      throw new Error(
        "Reward information could not be verified."
      );
    }

    if (
      s.leaderboardRank != null &&
      count(s.leaderboardRank) < 1
    ) {
      throw new Error(
        "Rank could not be verified."
      );
    }

    if (
      !Array.isArray(payload.referrals) ||
      payload.referrals.length !== s.totalReferrals ||
      !Array.isArray(payload.leaderboard) ||
      !Array.isArray(payload.tower?.floors) ||
      payload.tower.floors.length !== CONFIG.maxFloors
    ) {
      throw new Error(
        "Referral records could not be verified."
      );
    }

    const ids = new Set();

    for (const row of payload.referrals) {
      if (
        !row.id ||
        row.id === member.id ||
        ids.has(row.id) ||
        row.rewardAmountAvailable !== false ||
        row.approvalIsDisplayOnly !== true
      ) {
        throw new Error(
          "Referral records could not be verified."
        );
      }

      ids.add(row.id);
    }

    const floors = new Set();

    for (const floor of payload.tower.floors) {
      if (
        !Number.isInteger(floor.floor) ||
        floor.floor < 1 ||
        floor.floor > CONFIG.maxFloors ||
        floors.has(floor.floor) ||
        typeof floor.filled !== "boolean" ||
        (
          floor.filled &&
          !ids.has(floor.referral?.id)
        )
      ) {
        throw new Error(
          "Tower floors could not be verified."
        );
      }

      floors.add(floor.floor);
    }

    const ranks = new Set();

    for (const row of payload.leaderboard) {
      if (
        count(row.rank) < 1 ||
        ranks.has(row.rank) ||
        count(row.totalReferrals) !==
          count(row.approvedReferrals) +
            count(row.pendingReferrals) ||
        recordedAmount(row.pendingAmount) >
          recordedAmount(row.earnedAmount) ||
        row.earningsIncludeHeldAwards !== true
      ) {
        throw new Error(
          "Leaderboard records could not be verified."
        );
      }

      ranks.add(row.rank);
    }

    const safe = {
      member: {
        id: payload.member.id,

        name: normalizeText(
          payload.member.name,
          "Member"
        ),

        referralCode: normalizeText(
          payload.member.referralCode
        ),

        referralLink: validatedReferralLink(payload),
      },

      entitlements: { ...e },
      summary: { ...s },

      recruitmentBonus:
        payload.recruitmentBonus || null,

      tower: {
        floors: payload.tower.floors,
      },

      referrals: payload.referrals,
      leaderboard: payload.leaderboard,
      leaderboardBasis: payload.leaderboardBasis,
      historical: normalizeHistoricalData(payload),
    };

    verifiedPayloads.add(safe);

    return safe;
  }

  function setText(selector, value) {
    document.querySelectorAll(selector).forEach(
      (node) => {
        node.textContent = normalizeText(value);
      }
    );
  }

  function setStatus(message, type = "info") {
    document
      .querySelectorAll("[data-referral-tower-status]")
      .forEach((node) => {
        node.hidden = !message;
        node.textContent = message || "";
        node.dataset.state = message ? type : "";
      });
  }

  function getFloorClass(floor) {
    if (!floor.filled) return "tower-floor empty";

    if (floor.state === "closed") {
      return "tower-floor closed";
    }

    if (floor.state === "pending") {
      return "tower-floor pending";
    }

    // Registration and signup approval do not establish an earned reward.
    return "tower-floor registered";
  }

  function renderSummary(payload) {
    const summary = payload.summary;

    renderHistoricalSummary(payload.historical);

    setText(
      "[data-referral-member-name]",
      payload.member.name
    );

    setText(
      "[data-referral-total]",
      summary.totalReferrals
    );

    setText(
      "[data-referral-approved]",
      summary.approvedReferrals
    );

    setText(
      "[data-referral-pending]",
      summary.pendingReferrals
    );

    setText(
      "[data-referral-earned]",
      money(summary.earnedAmount)
    );

    setText(
      "[data-referral-pending-money]",
      money(summary.pendingAmount)
    );

    setText(
      "[data-referral-team-earned]",
      money(summary.teamEarnings)
    );

    setText(
      "[data-referral-bonus-earned]",
      money(summary.totalRecruitmentBonusEarned)
    );

    setText(
      "[data-referral-rank]",
      summary.leaderboardRank
        ? `#${summary.leaderboardRank}`
        : "Unranked"
    );

    const bonus = payload.recruitmentBonus;
    const qualified = bonus?.qualifyingPersonalRecruits;

    const bonusVerified =
      bonus?.memberId === member.id &&
      bonus.qualificationPolicyReady === true &&
      Number.isSafeInteger(qualified) &&
      qualified >= 0 &&
      qualified === summary.qualifyingPersonalRecruits;

    setText(
      "[data-referral-next]",
      bonusVerified
        ? `${10 - (qualified % 10)} qualifying personal recruits to the next $100 milestone (${(Math.floor(qualified / 10) + 1) * 10} total). Only recorded awards are earnings.`
        : "Recruitment bonus qualification is awaiting verification. Signup approval alone does not confirm a bonus."
    );

    setText(
      "[data-referral-earnings-basis]",
      "Recorded direct rewards, including held awards. Held amounts are part of earned rewards, not an additional balance or confirmed payout."
    );

    setText(
      "[data-referral-membership]",
      entitlements.membershipType === "founder"
        ? `Lifetime Founder · ${entitlements.founderState} · Seat ${entitlements.founderSeatNumber} of 100. No regular $25 enrollment or $20 monthly charge. Founders may recruit.`
        : "Active regular membership. Recruiting rewards require verified qualifying payments."
    );

    setText(
      "[data-referral-pool-info]",
      "The shared founder pool receives $2 from each paid $20 membership. Founder distributions occur every three months; contributions are not personal earnings."
    );

    document
      .querySelectorAll("[data-referral-link]")
      .forEach((node) => {
        node.value = payload.member.referralLink;
        node.textContent = payload.member.referralLink;
      });

    document
      .querySelectorAll("[data-referral-copy]")
      .forEach((button) => {
        button.disabled = !payload.member.referralLink;
      });
  }

  function renderTower(payload) {
    const container = document.querySelector(
      "[data-referral-tower-floors]"
    );

    if (!container) return;

    const floors = [...payload.tower.floors].sort(
      (a, b) => b.floor - a.floor
    );

    container.innerHTML = floors
      .map(
        (floor) => `
          <div
            class="${getFloorClass(floor)}"
            title="${escapeHtml(floor.label || "Open floor")}"
          >
            <span class="tower-floor-number">${escapeHtml(floor.floor)}</span>

            <span class="tower-floor-name">
              ${escapeHtml(floor.label || "Open floor")}
            </span>

            <span class="tower-floor-money">
              ${floor.filled ? "Not itemized" : "—"}
            </span>
          </div>
        `
      )
      .join("");
  }

  function renderLeaderboard(payload) {
    const container = document.querySelector(
      "[data-referral-leaderboard]"
    );

    if (!container) return;

    const rows = payload.leaderboard;

    container.innerHTML = rows.length
      ? `
          <div class="tower-empty">
            Ranked by recorded direct rewards, including held awards.
            These amounts do not confirm payout eligibility.
          </div>
        ` +
        rows
          .map(
            (row) => `
              <div class="leaderboard-row">
                <div class="leaderboard-rank">
                  #${escapeHtml(row.rank)}
                </div>

                <div class="leaderboard-member">
                  <strong>
                    ${escapeHtml(row.referralName || "Member")}
                  </strong>

                  <span>
                    ${escapeHtml(row.totalReferrals)} referrals
                    •
                    ${escapeHtml(row.approvedReferrals)} approved
                  </span>

                  <span>
                    Recorded direct rewards • includes held awards
                  </span>
                </div>

                <div class="leaderboard-money">
                  ${escapeHtml(money(row.earnedAmount))}
                </div>
              </div>
            `
          )
          .join("")
      : `
          <div class="tower-empty">
            No recorded leaderboard activity yet.
          </div>
        `;

    container.innerHTML += historicalLeaderboardMarkup(payload.historical);
  }

  function renderRecentReferrals(payload) {
    const container = document.querySelector(
      "[data-referral-recent]"
    );

    if (!container) return;

    container.innerHTML = payload.referrals.length
      ? payload.referrals
          .slice(0, 8)
          .map(
            (referral) => `
              <div class="recent-referral-row">
                <div>
                  <strong>
                    ${escapeHtml(referral.name || "New Member")}
                  </strong>

                  <span>
                    ${escapeHtml(referral.statusLabel || "Registered")}
                  </span>
                </div>

                <div class="recent-referral-money">
                  Reward not itemized
                </div>
              </div>
            `
          )
          .join("")
      : `
          <div class="tower-empty">
            No personal referrals recorded yet.
            Your referral team stays saved when a payment is missed.
          </div>
        `;
  }

  function render(payload) {
    if (
      !verifiedPayloads.has(payload) ||
      !sessionVerified ||
      payload.member.id !== member?.id
    ) {
      throw new Error(
        "Reload to verify current referral records."
      );
    }

    state.payload = payload;

    renderSummary(payload);
    renderTower(payload);
    renderLeaderboard(payload);
    renderRecentReferrals(payload);
  }

  function clearDisplay(
    message =
      "Referral information could not be verified. Please refresh."
  ) {
    state.payload = null;

    renderHistoricalSummary(null);

    setText(
      "[data-referral-total], [data-referral-approved], [data-referral-pending], [data-referral-earned], [data-referral-pending-money], [data-referral-team-earned], [data-referral-bonus-earned], [data-referral-rank]",
      "—"
    );

    setText(
      "[data-referral-member-name], [data-referral-membership], [data-referral-earnings-basis], [data-referral-pool-info]",
      "Verification required"
    );

    setText(
      "[data-referral-next]",
      "Recruitment bonus qualification is awaiting verification."
    );

    setText(
      "[data-referral-tower-floors], [data-referral-leaderboard], [data-referral-recent]",
      message
    );

    document
      .querySelectorAll("[data-referral-link]")
      .forEach((node) => {
        node.value = "";
        node.textContent = "";
      });

    document
      .querySelectorAll("[data-referral-copy]")
      .forEach((button) => {
        button.disabled = true;
      });
  }

  async function copyReferralLink() {
    if (copying) return;

    const link = state.payload?.member?.referralLink;

    if (
      !sessionVerified ||
      !entitlements?.canRecruit ||
      !link
    ) {
      setStatus(
        "Referral link is not available yet. Refresh to verify your membership.",
        "error"
      );
      return;
    }

    copying = true;

    try {
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error("Clipboard unavailable");
        }

        await navigator.clipboard.writeText(link);
      } catch {
        const field = document.createElement("textarea");

        field.value = link;
        field.readOnly = true;
        field.style.position = "fixed";
        field.style.opacity = "0";

        const previous = document.activeElement;

        try {
          document.body.appendChild(field);
          field.select();

          if (document.execCommand("copy") !== true) {
            throw new Error("Copy not confirmed");
          }
        } finally {
          field.remove();
          previous?.focus?.();
        }
      }

      setStatus("Referral link copied.", "success");
    } catch {
      setStatus(
        "Copy failed. Highlight and copy the verified referral link manually.",
        "error"
      );
    } finally {
      copying = false;
    }
  }

  async function loadTower() {
    if (loadingPromise || redirecting) {
      return loadingPromise;
    }

    loadingPromise = (async () => {
      state.loading = true;

      sessionVerified = false;
      member = null;
      entitlements = null;

      clearDisplay("Checking verified referral records…");

      setStatus(
        "Loading your referral tower…",
        "info"
      );

      document
        .querySelectorAll("[data-referral-tower-refresh]")
        .forEach((button) => {
          button.disabled = true;
        });

      try {
        const eligible = await loadSession();

        if (!eligible) {
          setStatus(
            entitlements.membershipType === "founder"
              ? "Your founder membership needs review. Regular enrollment and monthly charges do not apply. Your referral team remains saved."
              : "Your membership needs review before recruiting is available. Your referral team remains saved.",
            "warning"
          );

          return false;
        }

        const payload = await fetchJson(
          CONFIG.endpoint
        );

        render(validatePayload(payload));

        setStatus(
          "Referral tower verified. Signup approvals are not earnings; recorded direct rewards include held awards. Payout eligibility is checked separately.",
          "success"
        );

        return true;
      } catch (error) {
        clearDisplay();
        sessionVerified = false;

        if (error.status === 401) {
          await redirectIfSessionEnded();
        }

        setStatus(
          error.status === 403
            ? "Referral access needs review. Your team remains saved. Refresh your membership or contact support."
            : "Referral information is temporarily unavailable. Please refresh; your saved records have not been changed.",
          "error"
        );

        return false;
      } finally {
        state.loading = false;

        document
          .querySelectorAll("[data-referral-tower-refresh]")
          .forEach((button) => {
            button.disabled = false;
          });
      }
    })();

    try {
      return await loadingPromise;
    } finally {
      loadingPromise = null;
    }
  }

  function injectStyles() {
    if (
      document.getElementById(
        "cardleo-referral-tower-styles"
      )
    ) {
      return;
    }

    const style = document.createElement("style");

    style.id = "cardleo-referral-tower-styles";

    style.textContent = `
      .referral-tower-section {
        margin: 0 0 22px;
      }

      .referral-tower-shell {
        display: grid;
        grid-template-columns: 0.95fr 1.05fr;
        gap: 22px;
        align-items: stretch;
      }

      .referral-tower-card,
      .referral-board-card {
        position: relative;
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 30px;
        background:
          radial-gradient(circle at top, rgba(215,179,106,0.13), transparent 34%),
          linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.018)),
          rgba(10,19,35,0.84);
        box-shadow: 0 24px 70px rgba(0,0,0,0.34);
        padding: 28px;
        overflow: hidden;
      }

      .referral-tower-card::before,
      .referral-board-card::before {
        content: "";
        position: absolute;
        inset: 0;
        pointer-events: none;
        background: linear-gradient(135deg, rgba(255,255,255,0.055), transparent 34%, rgba(215,179,106,0.045));
      }

      .referral-tower-top,
      .referral-board-top {
        position: relative;
        z-index: 1;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 18px;
      }

      .referral-tower-title {
        margin: 0;
        font-size: clamp(1.35rem, 3vw, 2rem);
        line-height: 1;
        letter-spacing: -0.04em;
      }

      .referral-tower-copy {
        margin: 8px 0 0;
        color: rgba(245,247,251,0.72);
        line-height: 1.65;
      }

      .referral-link-row {
        position: relative;
        z-index: 1;
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 10px;
        margin: 18px 0;
      }

      .referral-link-input {
        width: 100%;
        min-height: 46px;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.1);
        background: rgba(255,255,255,0.04);
        color: #f5f7fb;
        padding: 0 16px;
        outline: none;
      }

      .tower-visual {
        position: relative;
        z-index: 1;
        max-width: 430px;
        margin: 0 auto;
        padding: 18px;
        border-radius: 26px;
        background:
          radial-gradient(circle at top, rgba(241,208,141,0.12), transparent 34%),
          rgba(255,255,255,0.025);
        border: 1px solid rgba(255,255,255,0.06);
      }

      .referral-lions {
        width: min(220px, 58vw);
        margin: 0 auto 8px;
        filter: drop-shadow(0 14px 32px rgba(215,179,106,0.34));
      }

      .tower-lions-fallback {
        width: min(220px, 58vw);
        margin: 0 auto 10px;
        padding: 18px;
        text-align: center;
        border-radius: 24px;
        border: 1px solid rgba(215,179,106,0.28);
        color: #fff;
        text-shadow:
          0 0 8px rgba(215,179,106,0.95),
          0 0 18px rgba(215,179,106,0.45);
        font-size: 2rem;
        font-weight: 900;
        letter-spacing: 0.08em;
        background: rgba(215,179,106,0.08);
      }

      .tower-spire {
        width: 62%;
        height: 34px;
        margin: 0 auto;
        clip-path: polygon(50% 0%, 100% 100%, 0% 100%);
        background: linear-gradient(135deg, #f1d08d, #b98625);
        box-shadow: 0 14px 34px rgba(215,179,106,0.2);
      }

      .tower-base {
        height: 22px;
        width: 88%;
        margin: 8px auto 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #f1d08d, #8b6a2d);
        box-shadow: 0 0 28px rgba(215,179,106,0.26);
      }

      .tower-floors {
        display: flex;
        flex-direction: column;
        gap: 7px;
        margin-top: 8px;
      }

      .tower-floor {
        display: grid;
        grid-template-columns: 42px 1fr auto;
        gap: 12px;
        align-items: center;
        min-height: 42px;
        padding: 8px 12px;
        border-radius: 15px;
        border: 1px solid rgba(255,255,255,0.08);
        background: rgba(255,255,255,0.035);
      }

      .tower-floor.earned {
        background: linear-gradient(135deg, rgba(241,208,141,0.92), rgba(199,156,82,0.92));
        border-color: rgba(241,208,141,0.5);
        color: #1a1307;
        box-shadow: 0 10px 24px rgba(215,179,106,0.18);
      }

      .tower-floor.registered {
        border-color: rgba(241,208,141,0.45);
        background: rgba(215,179,106,0.12);
      }

      .tower-floor.pending {
        background: linear-gradient(135deg, rgba(255,255,255,0.2), rgba(255,255,255,0.08));
        border-color: rgba(255,255,255,0.14);
      }

      .tower-floor.closed {
        opacity: 0.5;
      }

      .tower-floor.empty {
        opacity: 0.34;
      }

      .tower-floor-number {
        width: 31px;
        height: 31px;
        border-radius: 999px;
        display: inline-grid;
        place-items: center;
        font-size: 0.78rem;
        font-weight: 900;
        color: #120d05;
        background: linear-gradient(135deg, #f1d08d, #c79c52);
      }

      .tower-floor.earned .tower-floor-number {
        background: rgba(26,19,7,0.15);
        color: #1a1307;
      }

      .tower-floor-name {
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .tower-floor-money {
        font-weight: 900;
        color: #f1d08d;
      }

      .tower-floor.earned .tower-floor-money {
        color: #065f36;
      }

      .tower-stats-grid {
        position: relative;
        z-index: 1;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
        margin-top: 18px;
      }

      .tower-stat {
        padding: 15px;
        border-radius: 18px;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.08);
      }

      .tower-stat span {
        display: block;
        color: rgba(245,247,251,0.58);
        font-size: 0.72rem;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        margin-bottom: 6px;
      }

      .tower-stat strong {
        display: block;
        font-size: 1.2rem;
        color: #f5f7fb;
      }

      .leaderboard-list,
      .recent-referrals-list {
        position: relative;
        z-index: 1;
        display: grid;
        gap: 12px;
      }

      .leaderboard-row,
      .recent-referral-row {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: 14px;
        align-items: center;
        padding: 14px;
        border-radius: 18px;
        background: rgba(255,255,255,0.035);
        border: 1px solid rgba(255,255,255,0.08);
      }

      .recent-referral-row {
        grid-template-columns: 1fr auto;
      }

      .leaderboard-rank {
        width: 42px;
        height: 42px;
        display: grid;
        place-items: center;
        border-radius: 14px;
        background: linear-gradient(135deg, #f1d08d, #c79c52);
        color: #120d05;
        font-weight: 900;
      }

      .leaderboard-member span,
      .recent-referral-row span {
        display: block;
        margin-top: 4px;
        color: rgba(245,247,251,0.62);
        font-size: 0.9rem;
      }

      .leaderboard-money,
      .recent-referral-money {
        color: #f1d08d;
        font-weight: 900;
      }

      .tower-empty {
        padding: 16px;
        border-radius: 18px;
        border: 1px dashed rgba(255,255,255,0.16);
        color: rgba(245,247,251,0.68);
        text-align: center;
      }

      [data-referral-tower-status] {
        position: relative;
        z-index: 1;
        margin-top: 16px;
        padding: 14px 16px;
        border-radius: 16px;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.08);
        color: rgba(245,247,251,0.72);
      }

      [data-referral-tower-status][data-state="success"] {
        color: #bfffe5;
        border-color: rgba(21,209,143,0.24);
        background: rgba(21,209,143,0.1);
      }

      [data-referral-tower-status][data-state="error"] {
        color: #ffd2d8;
        border-color: rgba(255,111,125,0.24);
        background: rgba(255,111,125,0.1);
      }

      @media (max-width: 1120px) {
        .referral-tower-shell {
          grid-template-columns: 1fr;
        }
      }

      @media (max-width: 760px) {
        .referral-tower-card,
        .referral-board-card {
          padding: 22px;
        }

        .referral-tower-top,
        .referral-board-top {
          flex-direction: column;
        }

        .referral-link-row {
          grid-template-columns: 1fr;
        }

        .tower-stats-grid {
          grid-template-columns: 1fr;
        }

        .tower-floor {
          grid-template-columns: 34px 1fr;
        }

        .tower-floor-money {
          grid-column: 2;
        }

        .leaderboard-row {
          grid-template-columns: auto 1fr;
        }

        .leaderboard-money {
          grid-column: 2;
        }
      }
    `;

    document.head.appendChild(style);
  }

  function bindEvents() {
    if (eventsBound) return;

    eventsBound = true;

    document
      .querySelectorAll("[data-referral-tower-refresh]")
      .forEach((button) => {
        if (
          button.dataset.boundReferralRefresh === "true"
        ) {
          return;
        }

        button.dataset.boundReferralRefresh = "true";

        button.addEventListener("click", (event) => {
          event?.preventDefault?.();
          return loadTower();
        });
      });

    document
      .querySelectorAll("[data-referral-copy]")
      .forEach((button) => {
        if (
          button.dataset.boundReferralCopy === "true"
        ) {
          return;
        }

        button.dataset.boundReferralCopy = "true";

        button.addEventListener("click", (event) => {
          event?.preventDefault?.();
          return copyReferralLink();
        });
      });

    window.addEventListener(
      "cardleo:auth-ready",
      () => {
        if (!state.loading) void loadTower();
      }
    );

    window.addEventListener(
      "cardleo:auth-failed",
      () => {
        if (!state.loading) void loadTower();
      }
    );

    window.addEventListener("pageshow", (event) => {
      if (event.persisted) void loadTower();
    });
  }

  async function init() {
    if (initialized) return loadingPromise;

    initialized = true;

    injectStyles();
    bindEvents();

    return loadTower();
  }

  window.CardLeoReferralTower = Object.freeze({
    version: "86",
    mode: "external",

    init,
    reload: loadTower,

    getState() {
      return JSON.parse(
        JSON.stringify({
          loading: state.loading,
          payload: state.payload,
        })
      );
    },
  });

  void init();
})();