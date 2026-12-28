// assets/js/portal-referral-tower.js
// FILE 86 — CARD LEO REWARDS
// PRIVATE REFERRAL TOWER
// DIRECT AND SECOND-LEVEL MEMBER NETWORK

(function bootReferralTower() {
  "use strict";

  /* ============================================================
     DOCUMENT INITIALIZATION
  ============================================================ */

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootReferralTower,
      { once: true }
    );

    return;
  }

  if (
    window.CardLeoReferralTower?.version === "86"
  ) {
    return;
  }


  /* ============================================================
     PREVENT DUPLICATE DASHBOARD CONTROLLERS
  ============================================================ */

  const dashboardOwnsTower =
    document.body.dataset.dashboardVersion === "34" ||
    document.body.dataset.dashboardController === "external" ||
    window.CardLeoDashboard?.mode === "external";

  const externalTower =
    document.body.dataset.referralTowerController ===
    "external";

  const towerExists = Boolean(
    document.querySelector(
      "[data-referral-tower-floors]"
    )
  );

  if (
    (dashboardOwnsTower && !externalTower) ||
    !towerExists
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


  /* ============================================================
     CONFIGURATION
  ============================================================ */

  const CONFIG = Object.freeze({
    endpoint:
      "/api/portal/referral-tower",

    meEndpoint:
      "/api/auth/me",

    loginPage:
      "/login.html",

    maxFloors:
      12,

    maxLeaderboardRows:
      10,

    privateScope:
      "private_two_level_network",

    leaderboardBasis:
      "recorded_direct_referral_awards",

    historicalBasis:
      "legacy_opening_balance_total",

    directReward:
      7,

    teamReward:
      1,

    founderPoolContribution:
      2,

    bonusAmount:
      100,

    bonusMilestone:
      10,

    requestTimeout:
      25000,
  });


  /* ============================================================
     STATE
  ============================================================ */

  const state = {
    loading: false,
    payload: null,
    member: null,
    entitlements: null,
    sessionVerified: false,
    generation: 0,
    controller: null,
  };

  let initialized = false;

  let eventsBound = false;

  let copying = false;

  let redirecting = false;

  let loadingPromise = null;

  const verifiedPayloads = new WeakSet();

  const USD = new Intl.NumberFormat(
    "en-US",
    {
      style: "currency",
      currency: "USD",
    }
  );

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


  /* ============================================================
     GENERAL HELPERS
  ============================================================ */

  function isObject(value) {
    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function normalizeText(
    value,
    fallback = ""
  ) {
    const result =
      String(value ?? "").trim();

    return result || fallback;
  }

  function check(condition) {
    if (!condition) {
      throw new Error(
        "Referral information could not be verified."
      );
    }
  }

  function count(value) {
    check(
      Number.isSafeInteger(value) &&
      value >= 0
    );

    return value;
  }

  function recordedAmount(value) {
    check(
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      Number.isSafeInteger(
        Math.round(value * 100)
      ) &&
      Math.abs(
        value * 100 -
        Math.round(value * 100)
      ) < 0.000001
    );

    return value;
  }

  function money(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0
    ) {
      return "—";
    }

    return USD.format(value);
  }

  function unwrap(payload) {
    if (!isObject(payload)) {
      return {};
    }

    return isObject(payload.data)
      ? payload.data
      : payload;
  }

  function initials(name) {
    return normalizeText(name)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0])
      .join("")
      .toUpperCase();
  }

  function selectAll(selector) {
    return Array.from(
      document.querySelectorAll(selector)
    );
  }

  function createNode(
    tag,
    className = "",
    value = null
  ) {
    const element =
      document.createElement(tag);

    if (className) {
      element.className = className;
    }

    if (value !== null && value !== undefined) {
      element.textContent = String(value);
    }

    return element;
  }

  function setText(selector, value) {
    selectAll(selector).forEach(element => {
      element.textContent =
        normalizeText(value);
    });
  }

  function setStatus(
    message,
    type = "info"
  ) {
    selectAll(
      "[data-referral-tower-status]"
    ).forEach(element => {
      element.hidden = !message;

      element.textContent =
        message || "";

      element.dataset.state =
        message ? type : "";
    });
  }

  function setRefreshDisabled(disabled) {
    selectAll(
      "[data-referral-tower-refresh]"
    ).forEach(button => {
      button.disabled = Boolean(disabled);
    });
  }

  function currentRequest(generation) {
    return (
      generation === state.generation &&
      !redirecting
    );
  }


  /* ============================================================
     SECURE API REQUESTS
  ============================================================ */

  async function fetchJson(
    url,
    parentSignal = null
  ) {
    const controller =
      new AbortController();

    const abort = () => {
      controller.abort();
    };

    if (parentSignal?.aborted) {
      controller.abort();
    }

    parentSignal?.addEventListener(
      "abort",
      abort,
      { once: true }
    );

    const timer = setTimeout(
      abort,
      CONFIG.requestTimeout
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
          "Referral information is unavailable."
        );

        error.status = response.status;

        throw error;
      }

      return unwrap(payload);

    } finally {
      clearTimeout(timer);

      parentSignal?.removeEventListener(
        "abort",
        abort
      );
    }
  }


  /* ============================================================
     MEMBERSHIP ENTITLEMENT VALIDATION
  ============================================================ */

  function readEntitlements(data) {
    const e =
      data?.entitlements ||
      data?.member?.entitlements;

    check(
      isObject(e) &&
      [
        "regular",
        "founder",
      ].includes(e.membershipType)
    );

    for (
      const key of [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "canRecruit",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ]
    ) {
      check(
        typeof e[key] === "boolean"
      );
    }

    if (e.membershipType === "regular") {
      check(
        !e.isLifetimeFounder &&
        e.requiresMonthlyPayment
      );
    }

    if (e.membershipType === "founder") {
      check(
        !e.requiresMonthlyPayment
      );

      if (e.membershipActive) {
        check(
          e.isLifetimeFounder === true &&
          /^[A-Z]{2}$/.test(
            e.founderState || ""
          ) &&
          Number.isInteger(
            e.founderSeatNumber
          ) &&
          e.founderSeatNumber >= 1 &&
          e.founderSeatNumber <= 100
        );
      }
    }

    return {
      ...e,
    };
  }


  /* ============================================================
     AUTHENTICATED MEMBER SESSION
  ============================================================ */

  async function loadSession(
    generation,
    signal
  ) {
    const data = await fetchJson(
      CONFIG.meEndpoint,
      signal
    );

    if (!currentRequest(generation)) {
      return false;
    }

    const member =
      data.member ||
      data.profile ||
      data.user;

    if (!member?.id) {
      const error = new Error(
        "Membership identity unavailable."
      );

      if (data.authenticated === false) {
        error.status = 401;
      }

      throw error;
    }

    const e = readEntitlements(data);

    check(
      data.authenticated === true ||
      data.requiresPayment === true ||
      data.requires_payment === true ||
      e.membershipType === "founder"
    );

    state.member = {
      id: member.id,

      referralCode: normalizeText(
        member.referral_code ||
        member.referralCode
      ),
    };

    state.entitlements = e;

    state.sessionVerified = true;

    return (
      e.membershipActive === true &&
      e.canAccessPortal === true &&
      e.canRecruit === true
    );
  }


  /* ============================================================
     CONFIRM EXPIRED SESSION
  ============================================================ */

  async function redirectIfSessionEnded(
    generation
  ) {
    if (redirecting) {
      return;
    }

    let ended = false;

    try {
      const data = await fetchJson(
        CONFIG.meEndpoint
      );

      ended =
        data.authenticated === false &&
        data.requiresPayment !== true &&
        data.requires_payment !== true &&
        !(
          data.member ||
          data.profile ||
          data.user
        )?.id;

    } catch (error) {
      ended = error.status === 401;
    }

    if (
      ended &&
      currentRequest(generation)
    ) {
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


  /* ============================================================
     VERIFIED PERSONAL REFERRAL LINK
  ============================================================ */

  function validatedReferralLink(payload) {
    const code = normalizeText(
      payload.member?.referralCode
    );

    if (
      !code ||
      code !== state.member?.referralCode
    ) {
      return "";
    }

    try {
      const url = new URL(
        payload.member.referralLink
      );

      const allowedOrigins = new Set([
        window.location.origin,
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
          key => key !== "ref"
        )
      ) {
        return "";
      }

      return url.href;

    } catch {
      return "";
    }
  }


  /* ============================================================
     PRIVATE NETWORK VALIDATION

     Reject:
     - Global leaderboard responses
     - Wrong member responses
     - Unsupported referral levels
     - Invalid referral counts
     - Duplicate referral identities
     - Unverified historical leaderboard responses
  ============================================================ */

  function validatePrivateNetwork(payload) {
    check(
      state.sessionVerified &&
      state.member?.id &&
      payload.authenticated === true &&
      payload.simulated === false &&
      payload.member?.id === state.member.id &&
      payload.leaderboardScope ===
        CONFIG.privateScope &&
      payload.historicalLeaderboardScope ===
        CONFIG.privateScope &&
      payload.leaderboardBasis ===
        CONFIG.leaderboardBasis &&
      payload.historicalLeaderboardBasis ===
        CONFIG.historicalBasis
    );

    check(
      Array.isArray(payload.referrals) &&
      Array.isArray(payload.teamReferrals) &&
      Array.isArray(payload.leaderboard) &&
      Array.isArray(payload.historicalLeaderboard)
    );

    const directIds = new Set();

    const teamIds = new Set();

    const allIds = new Set();

    for (const row of payload.referrals) {
      check(
        typeof row?.id === "string" &&
        row.id.trim() &&
        row.id !== state.member.id &&
        !allIds.has(row.id) &&
        row.relationship === "direct" &&
        row.rewardAmountAvailable === false &&
        row.approvalIsDisplayOnly === true
      );

      directIds.add(row.id);

      allIds.add(row.id);
    }

    for (const row of payload.teamReferrals) {
      check(
        typeof row?.id === "string" &&
        row.id.trim() &&
        row.id !== state.member.id &&
        !allIds.has(row.id) &&
        row.relationship === "team" &&
        row.rewardAmountAvailable === false &&
        row.approvalIsDisplayOnly === true
      );

      teamIds.add(row.id);

      allIds.add(row.id);
    }

    check(
      teamIds.size === 0 ||
      directIds.size > 0
    );

    check(
      payload.leaderboardMemberCount ===
        allIds.size
    );

    if (allIds.size === 0) {
      check(
        payload.leaderboard.length === 0 &&
        payload.historicalLeaderboard.length === 0
      );
    }

    /*
     * The API determines ownership using permanent
     * referral relationships in the database.
     *
     * When a leaderboard member ID is supplied,
     * independently verify it against the network.
     */

    for (
      const rows of [
        payload.leaderboard,
        payload.historicalLeaderboard,
      ]
    ) {
      check(
        rows.length <= Math.min(
          CONFIG.maxLeaderboardRows,
          allIds.size
        )
      );

      const remaining = {
        direct: directIds.size,
        team: teamIds.size,
      };

      const usedIds = new Set();

      for (
        let index = 0;
        index < rows.length;
        index++
      ) {
        const row = rows[index];

        check(
          isObject(row) &&
          row.rank === index + 1 &&
          typeof row.referralName === "string" &&
          row.referralName.trim() &&
          [
            "direct",
            "team",
          ].includes(row.relationship)
        );

        remaining[row.relationship]--;

        check(
          remaining[row.relationship] >= 0
        );

        const memberId =
          row.memberId ||
          row.member_id ||
          row.id;

        if (memberId) {
          check(
            memberId !== state.member.id &&
            allIds.has(memberId) &&
            !usedIds.has(memberId)
          );

          if (row.relationship === "direct") {
            check(directIds.has(memberId));
          }

          if (row.relationship === "team") {
            check(teamIds.has(memberId));
          }

          usedIds.add(memberId);
        }
      }
    }

    return {
      directIds,
      teamIds,
      allIds,

      directCount:
        directIds.size,

      teamCount:
        teamIds.size,

      totalCount:
        allIds.size,
    };
  }


  /* ============================================================
     HISTORICAL EARNINGS VALIDATION
  ============================================================ */

  function historicalBreakdown(row) {
    if (!isObject(row)) {
      return null;
    }

    try {
      const direct = recordedAmount(
        row.historicalDirectEarnings
      );

      const team = recordedAmount(
        row.historicalTeamEarnings
      );

      const total = recordedAmount(
        row.historicalTotalReferralEarnings
      );

      const directCents =
        Math.round(direct * 100);

      const teamCents =
        Math.round(team * 100);

      const totalCents =
        Math.round(total * 100);

      if (
        !Number.isSafeInteger(
          directCents + teamCents
        ) ||
        directCents + teamCents !== totalCents
      ) {
        return null;
      }

      return {
        direct,
        team,
        total,
      };

    } catch {
      return null;
    }
  }

  function normalizeHistoricalData(payload) {
    const opening =
      payload.summary?.historicalOpeningBalance;

    const own =
      historicalBreakdown(payload.summary);

    const validOwn =
      own &&
      opening?.status === "recorded" &&
      opening.memberId === payload.member.id &&
      opening.historicalOnly === true &&
      opening.mergedIntoCurrentLedger === false &&
      opening.payoutEligible === null &&
      opening.payableCents === null &&
      opening.currency === "USD" &&
      opening.directCents ===
        Math.round(own.direct * 100) &&
      opening.teamCents ===
        Math.round(own.team * 100) &&
      opening.totalCents ===
        Math.round(own.total * 100) &&
      [
        "pending_review",
        "reconciled",
      ].includes(
        opening.reconciliationStatus
      );

    const result = {
      personal: validOwn
        ? {
            ...own,

            reconciliationStatus:
              opening.reconciliationStatus,
          }
        : null,

      personalStatus: validOwn
        ? "recorded"
        : opening?.status === "not_recorded"
          ? "not_recorded"
          : "unavailable",

      status: "unavailable",

      rows: [],
    };

    if (
      payload.historicalLeaderboardStatus !==
        "available"
    ) {
      return result;
    }

    const rows = [];

    for (
      const row of payload.historicalLeaderboard
    ) {
      const amounts =
        historicalBreakdown(row);

      check(
        amounts &&
        row.historicalOnly === true &&
        [
          "pending_review",
          "reconciled",
        ].includes(
          row.reconciliationStatus
        )
      );

      rows.push({
        rank: row.rank,

        referralName:
          normalizeText(
            row.referralName,
            "Card Leo Member"
          ),

        relationship:
          row.relationship,

        direct:
          amounts.direct,

        team:
          amounts.team,

        total:
          amounts.total,

        reconciliationStatus:
          row.reconciliationStatus,
      });
    }

    result.status = "available";

    result.rows = rows;

    return result;
  }

  function historyStatusLabel(status) {
    if (status === "pending_review") {
      return "Pending review";
    }

    if (status === "reconciled") {
      return "Reconciled";
    }

    if (status === "not_recorded") {
      return "No historical earnings recorded";
    }

    return "Unavailable";
  }


  /* ============================================================
     COMPLETE PAYLOAD VERIFICATION
  ============================================================ */

  function validatePayload(payload) {
    const e = readEntitlements(payload);

    check(
      state.sessionVerified &&
      payload.member?.id === state.member.id &&
      e.canAccessPortal &&
      e.canRecruit &&
      e.membershipActive
    );

    for (const key of entitlementKeys) {
      check(
        e[key] === state.entitlements[key]
      );
    }

    const network =
      validatePrivateNetwork(payload);

    const summary = payload.summary;

    check(
      isObject(summary) &&
      summary.rewardBasis ===
        "per_verified_monthly_payment" &&
      summary.approvalIsDisplayOnly === true &&
      summary.earningsIncludeHeldAwards === true &&
      summary.payoutVerificationRequired === true
    );

    check(
      count(summary.totalReferrals) ===
        count(summary.approvedReferrals) +
        count(summary.pendingReferrals)
    );

    check(
      summary.totalReferrals ===
        network.directCount
    );

    for (
      const key of [
        "earnedAmount",
        "pendingAmount",
        "teamEarnings",
        "totalRecruitmentBonusEarned",
      ]
    ) {
      recordedAmount(summary[key]);
    }

    check(
      summary.pendingAmount <=
        summary.earnedAmount
    );


    /* ----------------------------------------------------------
       TOWER FLOOR VALIDATION
    ---------------------------------------------------------- */

    check(
      Array.isArray(payload.tower?.floors) &&
      payload.tower.floors.length ===
        CONFIG.maxFloors
    );

    const floorNumbers = new Set();

    const floorMembers = new Set();

    const directById = new Map(
      payload.referrals.map(
        referral => [
          referral.id,
          referral,
        ]
      )
    );

    const floors = payload.tower.floors.map(
      floor => {
        check(
          Number.isInteger(floor.floor) &&
          floor.floor >= 1 &&
          floor.floor <= CONFIG.maxFloors &&
          !floorNumbers.has(floor.floor) &&
          typeof floor.filled === "boolean"
        );

        floorNumbers.add(floor.floor);

        if (!floor.filled) {
          return {
            floor: floor.floor,
            filled: false,
            state: "empty",
            label: "Open floor",
          };
        }

        const id = floor.referral?.id;

        check(
          network.directIds.has(id) &&
          !floorMembers.has(id)
        );

        floorMembers.add(id);

        const referral =
          directById.get(id);

        return {
          floor: floor.floor,

          filled: true,

          state:
            floor.state === "pending"
              ? "pending"
              : floor.state === "closed"
                ? "closed"
                : "registered",

          label: normalizeText(
            referral.name,
            "New Member"
          ),
        };
      }
    );


    /* ----------------------------------------------------------
       VERIFIED CURRENT LEADERBOARD
    ---------------------------------------------------------- */

    const leaderboard =
      payload.leaderboard.map(row => {
        check(
          count(row.totalReferrals) ===
            count(row.approvedReferrals) +
            count(row.pendingReferrals)
        );

        check(
          recordedAmount(row.pendingAmount) <=
            recordedAmount(row.earnedAmount)
        );

        check(
          row.earningsIncludeHeldAwards === true
        );

        return {
          rank: row.rank,

          referralName:
            normalizeText(
              row.referralName,
              "Card Leo Member"
            ),

          relationship:
            row.relationship,

          totalReferrals:
            row.totalReferrals,

          approvedReferrals:
            row.approvedReferrals,

          pendingReferrals:
            row.pendingReferrals,

          earnedAmount:
            row.earnedAmount,

          pendingAmount:
            row.pendingAmount,
        };
      });


    /* ----------------------------------------------------------
       VERIFIED DISPLAY DATA
    ---------------------------------------------------------- */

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

        referralLink:
          validatedReferralLink(payload),
      },

      entitlements: {
        ...e,
      },

      summary: {
        ...summary,

        // Never display the old company-wide ranking.
        leaderboardRank: null,
      },

      recruitmentBonus:
        payload.recruitmentBonus || null,

      network: {
        directCount:
          network.directCount,

        teamCount:
          network.teamCount,

        totalCount:
          network.totalCount,
      },

      tower: {
        floors,
      },

      referrals:
        payload.referrals.map(row => ({
          id: row.id,

          name: normalizeText(
            row.name,
            "New Member"
          ),

          statusLabel: normalizeText(
            row.statusLabel,
            "Registered"
          ),

          relationship: "direct",
        })),

      teamReferrals:
        payload.teamReferrals.map(row => ({
          id: row.id,

          name: normalizeText(
            row.name,
            "New Member"
          ),

          statusLabel: normalizeText(
            row.statusLabel,
            "Registered"
          ),

          relationship: "team",
        })),

      leaderboard,

      leaderboardScope:
        CONFIG.privateScope,

      historical:
        normalizeHistoricalData(payload),
    };

    verifiedPayloads.add(safe);

    return safe;
  }


  /* ============================================================
     PERSONAL HISTORICAL EARNINGS
  ============================================================ */

  function renderHistoricalSummary(history) {
    const personal = history.personal;

    setText(
      "[data-referral-historical-direct]",
      personal ? money(personal.direct) : "—"
    );

    setText(
      "[data-referral-historical-team]",
      personal ? money(personal.team) : "—"
    );

    setText(
      "[data-referral-historical-total]",
      personal ? money(personal.total) : "—"
    );

    setText(
      "[data-referral-historical-status]",

      historyStatusLabel(
        personal?.reconciliationStatus ||
        history.personalStatus
      )
    );
  }


  /* ============================================================
     MEMBER SUMMARY
  ============================================================ */

  function renderSummary(payload) {
    const summary = payload.summary;

    const network = payload.network;

    const e = payload.entitlements;

    renderHistoricalSummary(
      payload.historical
    );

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
      "[data-referral-direct-count]",
      network.directCount
    );

    setText(
      "[data-referral-team-count]",
      network.teamCount
    );

    setText(
      "[data-referral-network-count]",
      network.totalCount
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
      money(
        summary.totalRecruitmentBonusEarned
      )
    );

    setText(
      "[data-referral-rank]",
      "Private network"
    );


    /* ----------------------------------------------------------
       TEAM-BUILDING BONUS
    ---------------------------------------------------------- */

    const bonus =
      payload.recruitmentBonus;

    const qualified =
      bonus?.qualifyingPersonalRecruits;

    const bonusVerified =
      bonus?.memberId === payload.member.id &&
      bonus?.qualificationPolicyReady === true &&
      Number.isSafeInteger(qualified) &&
      qualified >= 0 &&
      qualified ===
        summary.qualifyingPersonalRecruits;

    if (bonusVerified) {
      const remaining =
        CONFIG.bonusMilestone -
        (
          qualified %
          CONFIG.bonusMilestone
        );

      const next =
        qualified + remaining;

      setText(
        "[data-referral-next]",

        `${qualified} qualifying personal recruits. ` +
        `${remaining} more until your next ` +
        `$${CONFIG.bonusAmount} team-building milestone ` +
        `(${next} total). ` +
        "Eligible bonuses are paid every three months."
      );

    } else {
      setText(
        "[data-referral-next]",

        "Recruit 10 qualifying new members to reach a " +
        "$100 team-building bonus milestone. " +
        "Qualification is verified separately. " +
        "Eligible bonuses are paid every three months."
      );
    }


    /* ----------------------------------------------------------
       REWARD INFORMATION
    ---------------------------------------------------------- */

    setText(
      "[data-referral-earnings-basis]",

      "$7 direct referral rewards and $1 team referral " +
      "rewards are based on qualifying membership payments. " +
      "Recorded earnings include held rewards. " +
      "Payout eligibility is verified separately."
    );


    /* ----------------------------------------------------------
       MEMBERSHIP INFORMATION
    ---------------------------------------------------------- */

    if (e.membershipType === "founder") {
      setText(
        "[data-referral-membership]",

        `Lifetime Founder · ${e.founderState} · ` +
        `Seat ${e.founderSeatNumber} of 100. ` +
        "No additional activation fee or monthly " +
        "membership charge. Founders can recruit " +
        "and earn qualifying referral rewards."
      );

    } else {
      setText(
        "[data-referral-membership]",

        "Active regular membership · " +
        "$25 one-time activation fee · " +
        "$20 monthly membership."
      );
    }

    setText(
      "[data-referral-pool-info]",

      "The Founder company-building pool receives " +
      "$2 from every qualifying $20 monthly membership " +
      "payment. Eligible Founder distributions are " +
      "paid every three months, subject to program rules."
    );


    /* ----------------------------------------------------------
       PERSONAL REFERRAL LINK
    ---------------------------------------------------------- */

    selectAll(
      "[data-referral-link]"
    ).forEach(element => {
      const link =
        payload.member.referralLink;

      if ("value" in element) {
        element.value = link;

      } else {
        element.textContent = link;
      }

      if (element.tagName === "A") {
        if (link) {
          element.href = link;
        } else {
          element.removeAttribute("href");
        }
      }
    });

    selectAll(
      "[data-referral-copy]"
    ).forEach(button => {
      button.disabled =
        !payload.member.referralLink;
    });
  }


  /* ============================================================
     REFERRAL TOWER FLOOR DISPLAY
  ============================================================ */

  function getFloorClass(floor) {
    if (!floor.filled) {
      return "tower-floor empty";
    }

    if (floor.state === "closed") {
      return "tower-floor closed";
    }

    if (floor.state === "pending") {
      return "tower-floor pending";
    }

    return "tower-floor registered";
  }

  function renderTower(payload) {
    const floors = [
      ...payload.tower.floors,
    ].sort(
      (a, b) => b.floor - a.floor
    );

    selectAll(
      "[data-referral-tower-floors]"
    ).forEach(container => {
      const fragment =
        document.createDocumentFragment();

      for (const floor of floors) {
        const row = createNode(
          "div",
          getFloorClass(floor)
        );

        row.title = floor.label;

        row.append(
          createNode(
            "span",
            "tower-floor-number",
            floor.floor
          ),

          createNode(
            "span",
            "tower-floor-name",
            floor.label
          ),

          createNode(
            "span",
            "tower-floor-money",

            !floor.filled
              ? "Open"
              : floor.state === "pending"
                ? "Pending"
                : floor.state === "closed"
                  ? "Closed"
                  : "Registered"
          )
        );

        fragment.append(row);
      }

      container.replaceChildren(fragment);
    });
  }


  /* ============================================================
     EMPTY PRIVATE NETWORK
  ============================================================ */

  function createEmptyNetwork() {
    const box = createNode(
      "div",
      "tower-empty private-network-empty"
    );

    box.append(
      createNode(
        "div",
        "private-network-icon",
        "♛"
      ),

      createNode(
        "h3",
        "private-network-title",
        "Start Building Your Team"
      ),

      createNode(
        "p",
        "private-network-description",

        "Your referral network is empty. " +
        "Share your personal referral link " +
        "to invite your first member."
      )
    );

    return box;
  }


  /* ============================================================
     PRIVATE CURRENT LEADERBOARD ROW
  ============================================================ */

  function createLeaderboardRow(row) {
    const line = createNode(
      "div",
      "leaderboard-row"
    );

    const rank = createNode(
      "span",
      "leaderboard-rank",
      `#${row.rank}`
    );

    const details = createNode(
      "div",
      "leaderboard-member"
    );

    const avatar = createNode(
      "span",
      "leaderboard-avatar",
      initials(row.referralName)
    );

    const identity = createNode(
      "div",
      "leaderboard-identity"
    );

    identity.append(
      createNode(
        "strong",
        "leaderboard-name",
        row.referralName
      ),

      createNode(
        "span",
        "leaderboard-relationship",

        row.relationship === "direct"
          ? "Direct Referral"
          : "Team Referral"
      ),

      createNode(
        "span",
        "leaderboard-detail",

        `${row.approvedReferrals} qualified · ` +
        `${row.pendingReferrals} pending`
      )
    );

    details.append(
      avatar,
      identity
    );

    const earnings = createNode(
      "div",
      "leaderboard-money",
      money(row.earnedAmount)
    );

    if (row.pendingAmount > 0) {
      earnings.append(
        createNode(
          "small",
          "leaderboard-held",

          `${money(row.pendingAmount)} held`
        )
      );
    }

    line.append(
      rank,
      details,
      earnings
    );

    return line;
  }


  /* ============================================================
     PRIVATE HISTORICAL LEADERBOARD
  ============================================================ */

  function createHistoricalLeaderboard(
    history
  ) {
    const section = createNode(
      "section",
      "private-historical-section"
    );

    section.append(
      createNode(
        "h3",
        "private-network-title",
        "Historical Referral Earnings"
      ),

      createNode(
        "p",
        "private-network-description",

        "Historical earnings recorded for your " +
        "direct and second-level referral network."
      )
    );

    for (const row of history.rows) {
      const line = createNode(
        "div",
        "leaderboard-row historical-row"
      );

      const identity = createNode(
        "div",
        "leaderboard-identity"
      );

      identity.append(
        createNode(
          "strong",
          "leaderboard-name",
          row.referralName
        ),

        createNode(
          "span",
          "leaderboard-relationship",

          row.relationship === "direct"
            ? "Direct Referral"
            : "Team Referral"
        ),

        createNode(
          "span",
          "leaderboard-detail",

          `Direct ${money(row.direct)} · ` +
          `Team ${money(row.team)}`
        )
      );

      const total = createNode(
        "div",
        "leaderboard-money",
        money(row.total)
      );

      total.append(
        createNode(
          "small",
          "leaderboard-held",

          historyStatusLabel(
            row.reconciliationStatus
          )
        )
      );

      line.append(
        createNode(
          "span",
          "leaderboard-rank",
          `#${row.rank}`
        ),

        identity,

        total
      );

      section.append(line);
    }

    return section;
  }


  /* ============================================================
     PRIVATE LEADERBOARD RENDERER
  ============================================================ */

  function renderLeaderboard(payload) {
    check(
      verifiedPayloads.has(payload) &&
      payload.member.id === state.member?.id &&
      payload.leaderboardScope ===
        CONFIG.privateScope
    );

    selectAll(
      "[data-referral-leaderboard]"
    ).forEach(container => {
      container.replaceChildren();

      const fragment =
        document.createDocumentFragment();

      const network = payload.network;

      if (network.totalCount === 0) {
        fragment.append(
          createEmptyNetwork()
        );

        container.replaceChildren(fragment);

        return;
      }

      const summary = createNode(
        "div",
        "private-network-summary"
      );

      summary.append(
        createNode(
          "span",
          "private-network-count",

          `${network.directCount} Direct`
        ),

        createNode(
          "span",
          "private-network-count",

          `${network.teamCount} Team`
        ),

        createNode(
          "span",
          "private-network-count",

          `${network.totalCount} Total`
        )
      );

      fragment.append(summary);

      if (payload.leaderboard.length) {
        for (const row of payload.leaderboard) {
          fragment.append(
            createLeaderboardRow(row)
          );
        }

      } else {
        fragment.append(
          createNode(
            "div",
            "tower-empty",
            "No recorded referral rewards yet."
          )
        );
      }

      if (
        payload.historical.status === "available" &&
        payload.historical.rows.length > 0
      ) {
        fragment.append(
          createHistoricalLeaderboard(
            payload.historical
          )
        );
      }

      container.replaceChildren(fragment);
    });


    /* ----------------------------------------------------------
       HIDE VIEW ALL WHEN NETWORK IS EMPTY
    ---------------------------------------------------------- */

    selectAll(
      "[data-referral-view-all]"
    ).forEach(element => {
      element.hidden =
        payload.network.totalCount === 0;
    });
  }


  /* ============================================================
     RECENT PERSONAL REFERRALS
  ============================================================ */

  function renderRecentReferrals(payload) {
    check(
      verifiedPayloads.has(payload)
    );

    selectAll(
      "[data-referral-recent]"
    ).forEach(container => {
      const fragment =
        document.createDocumentFragment();

      if (!payload.referrals.length) {
        fragment.append(
          createNode(
            "div",
            "tower-empty",
            "No personal referrals recorded yet."
          )
        );

        container.replaceChildren(fragment);

        return;
      }

      for (
        const referral of
        payload.referrals.slice(0, 8)
      ) {
        const row = createNode(
          "div",
          "recent-referral-row"
        );

        const details = createNode("div");

        details.append(
          createNode(
            "strong",
            "",
            referral.name
          ),

          createNode(
            "span",
            "leaderboard-detail",
            referral.statusLabel
          )
        );

        row.append(
          details,

          createNode(
            "div",
            "recent-referral-money",
            "Reward not itemized"
          )
        );

        fragment.append(row);
      }

      container.replaceChildren(fragment);
    });
  }


  /* ============================================================
     COMPLETE PRIVATE RENDER
  ============================================================ */

  function render(payload) {
    check(
      verifiedPayloads.has(payload) &&
      state.sessionVerified &&
      payload.member.id === state.member?.id
    );

    renderSummary(payload);

    renderTower(payload);

    renderLeaderboard(payload);

    renderRecentReferrals(payload);

    state.payload = payload;
  }


  /* ============================================================
     CLEAR PRIVATE MEMBER INFORMATION
  ============================================================ */

  function clearDisplay(message = "") {
    state.payload = null;

    const fields = [
      "member-name",
      "total",
      "approved",
      "pending",
      "direct-count",
      "team-count",
      "network-count",
      "earned",
      "pending-money",
      "team-earned",
      "bonus-earned",
      "historical-direct",
      "historical-team",
      "historical-total",
      "historical-status",
      "rank",
      "next",
      "membership",
      "pool-info",
      "earnings-basis",
    ];

    for (const field of fields) {
      setText(
        `[data-referral-${field}]`,
        "—"
      );
    }

    selectAll(
      "[data-referral-link]"
    ).forEach(element => {
      if ("value" in element) {
        element.value = "";
      }

      if (element.tagName === "A") {
        element.removeAttribute("href");
      }

      if (
        element.tagName !== "INPUT" &&
        element.tagName !== "TEXTAREA"
      ) {
        element.textContent = "";
      }
    });

    selectAll(
      "[data-referral-copy]"
    ).forEach(button => {
      button.disabled = true;
    });

    selectAll(
      "[data-referral-view-all]"
    ).forEach(element => {
      element.hidden = true;
    });

    for (
      const selector of [
        "[data-referral-tower-floors]",
        "[data-referral-leaderboard]",
        "[data-referral-recent]",
      ]
    ) {
      selectAll(selector).forEach(container => {
        container.replaceChildren();

        if (message) {
          container.append(
            createNode(
              "div",
              "tower-empty",
              message
            )
          );
        }
      });
    }
  }

  function invalidateSession() {
    state.generation++;

    state.controller?.abort();

    state.controller = null;

    state.member = null;

    state.entitlements = null;

    state.sessionVerified = false;

    state.loading = false;

    loadingPromise = null;

    clearDisplay();

    setRefreshDisabled(false);

    setStatus("");
  }


  /* ============================================================
     COPY PERSONAL REFERRAL LINK
  ============================================================ */

  async function copyReferralLink() {
    if (
      copying ||
      state.loading ||
      !state.sessionVerified ||
      !state.payload ||
      !verifiedPayloads.has(state.payload) ||
      state.payload.member.id !== state.member?.id
    ) {
      return false;
    }

    const link =
      state.payload.member.referralLink;

    const generation =
      state.generation;

    if (!link) {
      setStatus(
        "Your referral link is unavailable.",
        "warning"
      );

      return false;
    }

    copying = true;

    try {
      let copied = false;

      if (
        navigator.clipboard &&
        window.isSecureContext
      ) {
        try {
          await navigator.clipboard.writeText(
            link
          );

          copied = true;

        } catch {
          // Attempt manual browser fallback.
        }
      }

      if (
        !copied &&
        currentRequest(generation)
      ) {
        const field =
          document.createElement("textarea");

        field.value = link;

        field.readOnly = true;

        field.style.position = "fixed";

        field.style.left = "-9999px";

        document.body.append(field);

        try {
          field.select();

          copied =
            document.execCommand("copy");

        } finally {
          field.remove();
        }
      }

      check(copied);

      if (currentRequest(generation)) {
        setStatus(
          "Your personal referral link has been copied.",
          "success"
        );
      }

      return true;

    } catch {
      if (currentRequest(generation)) {
        setStatus(
          "Unable to copy automatically. Select your referral link and copy it manually.",
          "warning"
        );
      }

      return false;

    } finally {
      copying = false;
    }
  }


  /* ============================================================
     LOAD VERIFIED PRIVATE REFERRAL TOWER
  ============================================================ */

  async function loadTower() {
    if (loadingPromise || redirecting) {
      return loadingPromise || false;
    }

    state.controller?.abort();

    const controller =
      new AbortController();

    state.controller = controller;

    const generation =
      ++state.generation;

    state.loading = true;

    state.sessionVerified = false;

    state.member = null;

    state.entitlements = null;

    clearDisplay(
      "Checking your private referral records…"
    );

    setStatus(
      "Loading your referral network…",
      "info"
    );

    setRefreshDisabled(true);

    const request = (async () => {
      try {
        const eligible = await loadSession(
          generation,
          controller.signal
        );

        if (!currentRequest(generation)) {
          return false;
        }

        if (!eligible) {
          clearDisplay(
            "An active membership is required."
          );

          setStatus(
            state.entitlements?.membershipType ===
              "founder"

              ? "Your Founder membership needs review. Regular activation and monthly charges do not apply. Your referral team remains saved."

              : "Your membership needs review before recruiting is available. Your referral team remains saved.",

            "warning"
          );

          return false;
        }

        const payload = await fetchJson(
          CONFIG.endpoint,
          controller.signal
        );

        if (!currentRequest(generation)) {
          return false;
        }

        const verified =
          validatePayload(payload);

        if (!currentRequest(generation)) {
          return false;
        }

        render(verified);

        if (
          verified.network.totalCount === 0
        ) {
          setStatus(
            "Your private referral network is ready. Invite your first member to get started.",
            "info"
          );

        } else {
          setStatus(
            "Your private referral network is up to date. Recorded rewards include held awards. Payout eligibility is verified separately.",
            "success"
          );
        }

        return true;

      } catch (error) {
        if (!currentRequest(generation)) {
          return false;
        }

        clearDisplay(
          "Your private referral information is temporarily unavailable."
        );

        state.sessionVerified = false;

        state.member = null;

        state.entitlements = null;

        if (error.status === 401) {
          await redirectIfSessionEnded(
            generation
          );
        }

        if (currentRequest(generation)) {
          setStatus(
            error.status === 403

              ? "Referral access requires membership verification. Your saved team has not changed."

              : "Your private referral information could not be verified. Please refresh or contact support.",

            "error"
          );
        }

        return false;

      } finally {
        if (currentRequest(generation)) {
          state.loading = false;

          setRefreshDisabled(false);
        }
      }
    })();

    loadingPromise = request;

    try {
      return await request;

    } finally {
      if (loadingPromise === request) {
        loadingPromise = null;
      }
    }
  }


  /* ============================================================
     BLACK AND GOLD RESPONSIVE STYLING
  ============================================================ */

  function injectStyles() {
    if (
      document.getElementById(
        "cardleo-referral-tower-v86"
      )
    ) {
      return;
    }

    const style =
      document.createElement("style");

    style.id =
      "cardleo-referral-tower-v86";

    style.textContent = `
      [data-referral-tower-floors],
      [data-referral-leaderboard],
      [data-referral-recent] {
        --clr-gold: #edc86c;
        --clr-gold-light: #ffe6a1;
        --clr-white: #f7f4eb;
        --clr-muted: #b8b5ac;
        --clr-green: #62e99a;
        --clr-border: rgba(237, 200, 108, 0.19);

        min-width: 0;
        width: 100%;
        box-sizing: border-box;
      }

      [data-referral-tower-floors] *,
      [data-referral-leaderboard] *,
      [data-referral-recent] * {
        box-sizing: border-box;
      }

      [data-referral-tower-floors] {
        display: grid;
        gap: 10px;
      }

      [data-referral-tower-floors] .tower-floor {
        display: grid;
        grid-template-columns: 42px minmax(0, 1fr) auto;
        align-items: center;
        gap: 14px;

        padding: 15px 18px;

        border: 1px solid var(--clr-border);
        border-radius: 15px;

        background: linear-gradient(
          115deg,
          #11110f,
          #1b1913
        );

        color: var(--clr-white);
      }

      [data-referral-tower-floors] .tower-floor.empty {
        background: rgba(255, 255, 255, 0.018);
        border-style: dashed;
      }

      [data-referral-tower-floors] .tower-floor.registered {
        border-color: rgba(237, 200, 108, 0.45);
        background: linear-gradient(
          115deg,
          rgba(237, 200, 108, 0.07),
          rgba(237, 200, 108, 0.14)
        );
      }

      [data-referral-tower-floors] .tower-floor.pending {
        border-color: rgba(255, 190, 80, 0.4);
      }

      [data-referral-tower-floors] .tower-floor.closed {
        opacity: 0.65;
      }

      .tower-floor-number {
        display: grid;
        place-items: center;

        width: 36px;
        height: 36px;

        border-radius: 50%;

        color: #edc86c;
        background: rgba(237, 200, 108, 0.1);

        font-size: 14px;
        font-weight: 900;
      }

      .tower-floor-name {
        min-width: 0;
        overflow-wrap: anywhere;
        font-weight: 750;
      }

      .tower-floor-money {
        color: #edc86c;
        font-weight: 800;
        font-size: 13px;
      }

      [data-referral-leaderboard] {
        display: grid;
        gap: 12px;
      }

      .private-network-summary {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-bottom: 10px;
      }

      .private-network-count {
        display: inline-flex;
        align-items: center;

        padding: 9px 15px;

        color: #edc86c;
        background: rgba(237, 200, 108, 0.07);

        border: 1px solid rgba(237, 200, 108, 0.23);
        border-radius: 999px;

        font-size: 13px;
        font-weight: 800;
      }

      [data-referral-leaderboard] .leaderboard-row {
        display: grid;
        grid-template-columns: 48px minmax(0, 1fr) auto;
        align-items: center;
        gap: 15px;

        padding: 17px 16px;

        background: linear-gradient(
          115deg,
          #10100f,
          #191712
        );

        border: 1px solid var(--clr-border);
        border-radius: 16px;
      }

      .leaderboard-rank {
        color: #edc86c;
        font-size: 17px;
        font-weight: 900;
      }

      .leaderboard-member {
        display: flex;
        align-items: center;
        gap: 13px;
        min-width: 0;
      }

      .leaderboard-avatar {
        display: grid;
        place-items: center;

        flex-shrink: 0;

        width: 43px;
        height: 43px;

        border-radius: 50%;

        color: #ffe6a1;
        background: rgba(237, 200, 108, 0.13);

        border: 1px solid rgba(237, 200, 108, 0.24);

        font-size: 14px;
        font-weight: 900;
      }

      .leaderboard-identity {
        display: grid;
        gap: 5px;
        min-width: 0;
      }

      .leaderboard-name {
        color: #f7f4eb;
        font-size: 15px;
        font-weight: 800;
        overflow-wrap: anywhere;
      }

      .leaderboard-relationship {
        color: #edc86c;
        font-size: 12px;
        font-weight: 750;
      }

      .leaderboard-detail {
        display: block;
        color: #b8b5ac;
        font-size: 12px;
        line-height: 1.5;
      }

      .leaderboard-money {
        color: #62e99a;
        text-align: right;
        font-weight: 900;
        font-size: 17px;
      }

      .leaderboard-held {
        display: block;
        margin-top: 5px;

        color: #edc86c;
        font-size: 11px;
        font-weight: 700;
      }

      .private-historical-section {
        display: grid;
        gap: 12px;

        margin-top: 24px;
        padding-top: 22px;

        border-top: 1px solid rgba(237, 200, 108, 0.2);
      }

      .private-network-title {
        margin: 0;
        color: #edc86c;
        font-size: 21px;
        font-weight: 850;
        line-height: 1.3;
      }

      .private-network-description {
        margin: 0;
        color: #b8b5ac;
        font-size: 14px;
        line-height: 1.7;
      }

      .tower-empty {
        padding: 25px 18px;

        color: #b8b5ac;
        text-align: center;
        line-height: 1.7;

        background: rgba(255, 255, 255, 0.02);

        border: 1px solid rgba(237, 200, 108, 0.15);
        border-radius: 16px;
      }

      .private-network-empty {
        display: grid;
        justify-items: center;
        gap: 12px;

        padding: 35px 24px;

        background: radial-gradient(
          ellipse at top,
          rgba(237, 200, 108, 0.09),
          transparent 80%
        );
      }

      .private-network-icon {
        display: grid;
        place-items: center;

        width: 62px;
        height: 62px;

        color: #edc86c;
        background: rgba(237, 200, 108, 0.08);

        border: 1px solid rgba(237, 200, 108, 0.24);
        border-radius: 50%;

        font-size: 32px;
      }

      .private-network-empty .private-network-description {
        max-width: 400px;
      }

      [data-referral-recent] .recent-referral-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 14px;

        padding: 16px 0;

        border-bottom: 1px solid var(--clr-border);
      }

      .recent-referral-row strong {
        display: block;
        color: #f7f4eb;
        overflow-wrap: anywhere;
      }

      .recent-referral-money {
        color: #b8b5ac;
        font-size: 13px;
        text-align: right;
      }

      [data-referral-tower-status] {
        padding: 14px 18px;
        margin: 15px 0;

        border-radius: 14px;

        line-height: 1.6;
        font-size: 14px;
      }

      [data-referral-tower-status][data-state="info"] {
        color: #edc86c;
        background: rgba(237, 200, 108, 0.08);
        border: 1px solid rgba(237, 200, 108, 0.22);
      }

      [data-referral-tower-status][data-state="success"] {
        color: #73e5a2;
        background: rgba(98, 233, 154, 0.07);
        border: 1px solid rgba(98, 233, 154, 0.2);
      }

      [data-referral-tower-status][data-state="warning"] {
        color: #ffda83;
        background: rgba(255, 190, 80, 0.08);
        border: 1px solid rgba(255, 190, 80, 0.24);
      }

      [data-referral-tower-status][data-state="error"] {
        color: #ffb4b4;
        background: rgba(255, 100, 100, 0.08);
        border: 1px solid rgba(255, 100, 100, 0.24);
      }

      [data-referral-tower-status][hidden],
      [data-referral-view-all][hidden] {
        display: none !important;
      }

      [data-referral-copy]:disabled,
      [data-referral-tower-refresh]:disabled {
        cursor: not-allowed;
        opacity: 0.55;
      }

      @media (max-width: 640px) {
        [data-referral-tower-floors] .tower-floor {
          grid-template-columns: 34px minmax(0, 1fr);
          gap: 10px;
          padding: 13px;
        }

        .tower-floor-money {
          grid-column: 2;
        }

        [data-referral-leaderboard] .leaderboard-row {
          grid-template-columns: 36px minmax(0, 1fr);
          gap: 12px;
          padding: 14px;
        }

        .leaderboard-money {
          grid-column: 2;
          text-align: left;
        }

        .leaderboard-avatar {
          width: 36px;
          height: 36px;
          font-size: 12px;
        }

        .leaderboard-name {
          font-size: 14px;
        }

        .private-network-summary {
          gap: 7px;
        }

        .private-network-count {
          padding: 8px 11px;
          font-size: 12px;
        }

        .private-network-empty {
          padding: 28px 16px;
        }

        .private-network-title {
          font-size: 19px;
        }

        .private-network-description {
          font-size: 13px;
        }

        .tower-stats-grid {
          grid-template-columns: 1fr;
        }
      }
    `;

    document.head.appendChild(style);
  }


  /* ============================================================
     EVENT LISTENERS
  ============================================================ */

  function bindEvents() {
    if (eventsBound) {
      return;
    }

    eventsBound = true;


    /* ----------------------------------------------------------
       REFRESH PRIVATE NETWORK
    ---------------------------------------------------------- */

    selectAll(
      "[data-referral-tower-refresh]"
    ).forEach(button => {
      if (
        button.dataset.boundReferralRefresh ===
        "true"
      ) {
        return;
      }

      button.dataset.boundReferralRefresh =
        "true";

      button.addEventListener(
        "click",

        event => {
          event.preventDefault();

          void loadTower();
        }
      );
    });


    /* ----------------------------------------------------------
       COPY REFERRAL LINK
    ---------------------------------------------------------- */

    selectAll(
      "[data-referral-copy]"
    ).forEach(button => {
      if (
        button.dataset.boundReferralCopy ===
        "true"
      ) {
        return;
      }

      button.dataset.boundReferralCopy =
        "true";

      button.addEventListener(
        "click",

        event => {
          event.preventDefault();

          void copyReferralLink();
        }
      );
    });


    /* ----------------------------------------------------------
       AUTHENTICATION READY
    ---------------------------------------------------------- */

    window.addEventListener(
      "cardleo:auth-ready",

      () => {
        invalidateSession();

        void loadTower();
      }
    );


    /* ----------------------------------------------------------
       AUTHENTICATION FAILURE
    ---------------------------------------------------------- */

    window.addEventListener(
      "cardleo:auth-failed",

      () => {
        invalidateSession();

        setStatus(
          "Please sign in to view your private referral network.",
          "warning"
        );
      }
    );


    /* ----------------------------------------------------------
       LOGOUT PRIVACY PROTECTION
    ---------------------------------------------------------- */

    document.addEventListener(
      "click",

      event => {
        if (
          event.target.closest?.(
            "#logoutButton, [data-logout]"
          )
        ) {
          invalidateSession();
        }
      },

      true
    );


    /* ----------------------------------------------------------
       PREVENT BROWSER HISTORY FROM DISPLAYING OLD MEMBER DATA
    ---------------------------------------------------------- */

    window.addEventListener(
      "pagehide",

      () => {
        invalidateSession();
      }
    );

    window.addEventListener(
      "pageshow",

      event => {
        if (event.persisted) {
          invalidateSession();

          void loadTower();
        }
      }
    );
  }


  /* ============================================================
     INITIALIZATION
  ============================================================ */

  async function init() {
    if (initialized) {
      return loadingPromise ||
        Boolean(state.payload);
    }

    initialized = true;

    injectStyles();

    bindEvents();

    return loadTower();
  }


  /* ============================================================
     PUBLIC CONTROLLER INTERFACE
  ============================================================ */

  window.CardLeoReferralTower = Object.freeze({
    version: "86",

    mode: "external",

    leaderboardScope:
      CONFIG.privateScope,

    init,

    reload:
      loadTower,

    getState() {
      return JSON.parse(
        JSON.stringify({
          loading:
            state.loading,

          payload:
            state.sessionVerified
              ? state.payload
              : null,
        })
      );
    },
  });


  /* ============================================================
     START PRIVATE REFERRAL TOWER
  ============================================================ */

  void init();

})();