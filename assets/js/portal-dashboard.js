// assets/js/portal-dashboard.js
// FILE 85 — CARD LEO REWARDS
// PRIVATE MEMBER DASHBOARD

(() => {
  "use strict";

  /* ============================================================
     CONFIGURATION
  ============================================================ */

  const VERSION = "85";

  const NETWORK_SCOPE =
    "private_two_level_network";

  const MAX_FLOORS = 12;

  const API = Object.freeze({
    me: "/api/auth/me",
    overview: "/api/portal/overview",
    referrals: "/api/referrals/me",
    leaderboard: "/api/portal/referral-tower",
    rewards: "/api/portal/rewards",
    memberCard: "/api/cards/member-card",
    logout: "/api/auth/logout",
    billingPortal: "/portal/billing.html",
  });

  const USD = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  });

  const $ = id => document.getElementById(id);

  const state = {
    member: null,
    entitlements: null,
    access: null,
    sessionVerified: false,
    refreshPromise: null,
    controller: null,
    generation: 0,
    loggingOut: false,
    referralLink: "",
    hasLoaded: false,
    eventsBound: false,
  };


  /* ============================================================
     GENERAL HELPERS
  ============================================================ */

  function text(value, fallback = "") {
    const result = String(value ?? "").trim();

    return result || fallback;
  }

  function put(id, value) {
    const element = $(id);

    if (element) {
      element.textContent = String(value ?? "");
    }
  }

  function setClass(id, className) {
    const element = $(id);

    if (element) {
      element.className = className;
    }
  }

  function setDisabled(id, disabled) {
    const element = $(id);

    if (element) {
      element.disabled = Boolean(disabled);
    }
  }

  function setHidden(id, hidden) {
    const element = $(id);

    if (element) {
      element.hidden = Boolean(hidden);
    }
  }

  function check(condition) {
    if (!condition) {
      throw new Error(
        "Dashboard information could not be verified."
      );
    }
  }

  function titleCase(value) {
    return text(value)
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map(
        part =>
          part.charAt(0).toUpperCase() +
          part.slice(1).toLowerCase()
      )
      .join(" ");
  }

  function fullName(member = {}) {
    return (
      text(member.full_name) ||
      text(member.fullName) ||
      [
        text(member.first_name || member.firstName),
        text(member.last_name || member.lastName),
      ].filter(Boolean).join(" ") ||
      text(member.name) ||
      "Card Leo Member"
    );
  }

  function firstName(member = {}) {
    return (
      text(member.first_name || member.firstName) ||
      fullName(member).split(" ")[0] ||
      "Member"
    );
  }

  function initials(name) {
    return text(name)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0])
      .join("")
      .toUpperCase();
  }

  function validCount(value) {
    return (
      Number.isSafeInteger(value) &&
      value >= 0
    );
  }

  function validMoney(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0
    ) {
      return false;
    }

    const cents = Math.round(value * 100);

    return (
      Number.isSafeInteger(cents) &&
      Math.abs(value * 100 - cents) < 0.000001
    );
  }

  function money(value) {
    return validMoney(value)
      ? USD.format(value)
      : "—";
  }

  function setMoney(id, value) {
    put(id, money(value));
  }

  function node(tag, className = "", value = null) {
    const element = document.createElement(tag);

    if (className) {
      element.className = className;
    }

    if (value !== null && value !== undefined) {
      element.textContent = String(value);
    }

    return element;
  }

  function messageBox(message) {
    return node(
      "div",
      "empty-box",
      message
    );
  }

  function replace(id, ...children) {
    const element = $(id);

    if (element) {
      element.replaceChildren(...children);
    }
  }

  function createHeader(labels) {
    const header = node(
      "div",
      "table-row header"
    );

    for (const label of labels) {
      header.append(
        node("span", "", label)
      );
    }

    return header;
  }


  /* ============================================================
     NETWORK REQUESTS
  ============================================================ */

  function unwrap(payload) {
    if (
      payload?.data &&
      typeof payload.data === "object"
    ) {
      return payload.data;
    }

    return payload;
  }

  async function fetchJson(
    url,
    options = {},
    parentSignal = null
  ) {
    const controller = new AbortController();

    const abort = () => controller.abort();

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
      15000
    );

    try {
      const response = await fetch(url, {
        ...options,

        method: options.method || "GET",

        credentials: "same-origin",

        cache: "no-store",

        redirect: "error",

        signal: controller.signal,

        headers: {
          Accept: "application/json",

          ...(options.body
            ? {
                "Content-Type": "application/json",
              }
            : {}),

          ...(options.headers || {}),
        },
      });

      const payload = await response
        .json()
        .catch(() => null);

      if (
        !response.ok ||
        !payload ||
        payload.ok === false ||
        payload.success === false
      ) {
        const error = new Error(
          "The requested information could not be verified."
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
     AUTHENTICATION AND OWNERSHIP
  ============================================================ */

  function memberOf(payload) {
    return (
      payload?.member ||
      payload?.profile ||
      payload?.user ||
      null
    );
  }

  function verifiedEntitlements(payload) {
    const entitlements =
      payload?.entitlements ||
      payload?.member?.entitlements;

    check(
      entitlements &&
      [
        "regular",
        "founder",
      ].includes(
        entitlements.membershipType
      )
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
        typeof entitlements[key] === "boolean"
      );
    }

    return entitlements;
  }

  function verifyOwnedPayload(
    payload,
    financial = false
  ) {
    const member = memberOf(payload);

    const entitlements =
      verifiedEntitlements(payload);

    check(
      state.sessionVerified &&
      state.member?.id &&
      member?.id === state.member.id
    );

    for (
      const key of [
        "membershipType",
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "canRecruit",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ]
    ) {
      check(
        entitlements[key] ===
          state.entitlements[key]
      );
    }

    if (
      entitlements.membershipType === "founder"
    ) {
      check(
        entitlements.founderState ===
          state.entitlements.founderState
      );
    }

    if (financial) {
      check(
        payload.ledgerSource === "clr" &&
        payload.summary?.ledgerSource === "clr"
      );
    }

    return payload;
  }

  function isActive() {
    const e = state.entitlements;

    return Boolean(
      state.sessionVerified &&
      state.member?.id &&
      e?.membershipActive === true &&
      e.canAccessPortal === true &&
      (
        e.membershipType === "regular" ||
        (
          e.membershipType === "founder" &&
          e.isLifetimeFounder === true
        )
      )
    );
  }

  function canRecruit() {
    return (
      isActive() &&
      state.entitlements?.canRecruit === true
    );
  }

  function currentRequest(generation) {
    return (
      generation === state.generation &&
      !state.loggingOut
    );
  }

  async function confirmLoggedOut() {
    try {
      const result = await fetchJson(API.me);

      return (
        result?.authenticated === false &&
        !memberOf(result)?.id
      );

    } catch (error) {
      return error.status === 401;
    }
  }


  /* ============================================================
     PRIVATE INFORMATION CLEANUP
  ============================================================ */

  function clearPrivateTables() {
    replace("leaderboardTable");

    replace("historicalLeaderboardTable");

    replace("recentReferralsTable");

    replace("towerFloors");
  }

  function clearRewardValues() {
    for (
      const id of [
        "currentBalance",
        "totalEarned",
        "heldRewards",
        "reservedRewards",
        "paidRewards",
        "recruitmentBonusEarned",
        "founderPoolAwarded",
        "founderPoolPending",
        "founderPoolPaid",
        "directEarnings",
        "teamEarnings",
        "leaderboardTotal",
      ]
    ) {
      setMoney(id, null);
    }
  }

  function clearPrivateData() {
    state.generation++;

    state.controller?.abort();

    state.controller = null;

    state.member = null;

    state.entitlements = null;

    state.sessionVerified = false;

    state.access = null;

    state.referralLink = "";

    state.hasLoaded = false;

    clearPrivateTables();

    clearRewardValues();

    for (
      const id of [
        "totalReferrals",
        "pendingReferrals",
        "approvedReferrals",
        "teamReferrals",
      ]
    ) {
      put(id, "—");
    }

    if ($("referralLink")) {
      $("referralLink").value = "";
    }

    put("memberName", "Member");

    put("memberTierBadge", "Checking membership");

    put("membershipDetails", "");

    put("founderMembershipDetails", "");

    setHidden(
      "founderMembershipPanel",
      true
    );

    put("myCardHolderName", "");

    put(
      "myCardMaskedNumber",
      "•••• •••• •••• ••••"
    );

    setMoney(
      "myCardAvailableBalance",
      null
    );

    put(
      "myCardPendingBalance",
      "Pending: —"
    );

    put("bonusProgress", "");

    put("referralShareStatus", "");

    put("rewardsStatus", "");

    put("benefitsStatus", "");

    put("towerStatus", "");

    updateShareButtons();
  }


  /* ============================================================
     MEMBERSHIP DISPLAY
  ============================================================ */

  function renderMembership() {
    const e = state.entitlements;

    if (!e || !state.member) {
      return;
    }

    const founder =
      e.membershipType === "founder";

    const active = isActive();

    put(
      "memberName",
      firstName(state.member)
    );

    const tier = text(
      state.member.tier_name ||
      state.member.tierName ||
      state.member.membership_tier ||
      state.member.membershipTier ||
      state.member.tier,
      "Member"
    );

    put(
      "memberTierBadge",

      active
        ? founder
          ? "♛ Lifetime Founder"
          : `♛ ${titleCase(tier)}`
        : "Membership Review"
    );

    if (active && founder) {
      put(
        "membershipDetails",
        "Lifetime Founder • $1,000 one-time membership • No activation fee or monthly membership payment."
      );

    } else if (active) {
      put(
        "membershipDetails",
        "Regular membership • $25 one-time activation fee • $20 monthly membership."
      );

    } else {
      put(
        "membershipDetails",

        founder
          ? "Your Founder membership requires verification. Contact support if payment has already been completed."
          : "Your membership needs review. Your existing referral team remains saved."
      );
    }

    setHidden(
      "founderMembershipPanel",
      !(active && founder)
    );

    if (active && founder) {
      const founderState = text(
        e.founderState,
        "Under review"
      );

      const seat =
        Number.isInteger(e.founderSeatNumber)
          ? e.founderSeatNumber
          : "Under review";

      put(
        "founderMembershipDetails",

        `Permanent Founder state: ${founderState} • ` +
        `Seat ${seat} of 100. ` +
        "Lifetime membership includes access to eligible benefits, referral rewards and quarterly Founder pool distributions."
      );

    } else {
      put(
        "founderMembershipDetails",
        ""
      );
    }

    const action = $("membershipAction");

    if (action) {
      action.hidden = active;

      action.href = founder
        ? "/founders.html"
        : "/portal/billing.html";

      action.textContent = founder
        ? "Review Founder Membership"
        : "Review Membership";
    }

    updateReferralLink(state.member);

    updateShareButtons();
  }


  /* ============================================================
     ACCESS PERKS AND BENEFITS
  ============================================================ */

  function renderBenefitsStatus(payload = {}) {
    const access = payload.access || {};

    const member =
      memberOf(payload) ||
      state.member ||
      {};

    const status = text(
      access.amt_member_status ||
      access.member_status ||
      access.memberStatus ||
      member.access_member_status ||
      member.accessMemberStatus,
      "pending"
    ).toUpperCase();

    const suspended = [
      "SUSPEND",
      "SUSPENDED",
      "CLOSED",
      "INACTIVE",
    ].includes(status);

    const catalogReady =
      !suspended &&
      (
        access.catalog_ready === true ||
        payload.accessCatalog?.loaded === true
      );

    state.access = {
      status,
      suspended,
      catalogReady,
    };

    const button = $("openBenefitsButton");

    if (button) {
      button.href = "/portal/benefits.html";

      button.textContent =
        "Open My Benefits";
    }

    setClass(
      "benefitsStatus",
      "benefits-status"
    );

    if (!state.sessionVerified) {
      put(
        "benefitsStatus",
        "Checking your membership and benefits access…"
      );

      return;
    }

    if (
      !isActive() ||
      state.entitlements.canUseBenefits !== true
    ) {
      const founder =
        state.entitlements.membershipType ===
        "founder";

      setClass(
        "benefitsStatus",
        "benefits-status error"
      );

      put(
        "benefitsStatus",

        founder
          ? "Your Founder benefits require verification. Regular monthly charges do not apply."
          : "Benefits are unavailable while your membership requires review."
      );

      if (button) {
        button.href = founder
          ? "/founders.html"
          : "/portal/billing.html";

        button.textContent =
          "Review Membership";
      }

      return;
    }

    if (suspended) {
      setClass(
        "benefitsStatus",
        "benefits-status error"
      );

      put(
        "benefitsStatus",
        "Your Card Leo membership is active. Contact support to review your suspended Access Perks enrollment."
      );

      return;
    }

    if (catalogReady) {
      setClass(
        "benefitsStatus",
        "benefits-status success"
      );

      put(
        "benefitsStatus",
        "Your membership is active and your Access Perks catalog is available."
      );

      return;
    }

    put(
      "benefitsStatus",
      "Your membership is active. Open Benefits to check Access Perks availability or synchronize your membership."
    );
  }


  /* ============================================================
     REFERRAL LINKS
  ============================================================ */

  function cleanReferralCode(value) {
    let raw = text(value);

    if (!raw) {
      return "";
    }

    try {
      const url = new URL(raw);

      raw =
        url.searchParams.get("ref") ||
        url.searchParams.get("referral") ||
        url.searchParams.get("referral_code") ||
        url.searchParams.get("sponsor") ||
        url.searchParams.get("code") ||
        "";

    } catch {
      // Plain referral code.
    }

    return raw
      .replace(
        /^(ref|referral|referral_code|sponsor|code)=/i,
        ""
      )
      .toLowerCase()
      .replace(/[^a-z0-9._@-]/g, "");
  }

  function updateReferralLink(member) {
    const code = cleanReferralCode(
      member?.referral_code ||
      member?.referralCode
    );

    if (!canRecruit() || !code) {
      state.referralLink = "";

    } else {
      const url = new URL(
        "/signup.html",
        "https://www.cardleorewards.com"
      );

      url.searchParams.set(
        "ref",
        code
      );

      state.referralLink = url.href;
    }

    if ($("referralLink")) {
      $("referralLink").value =
        state.referralLink;
    }

    updateShareButtons();
  }

  function updateShareButtons() {
    const enabled = Boolean(
      canRecruit() &&
      state.referralLink
    );

    for (
      const id of [
        "copyReferralButton",
        "shareReferralButton",
        "textReferralButton",
        "emailReferralButton",
        "copyReferralTextButton",
        "promoShareButton",
      ]
    ) {
      setDisabled(id, !enabled);
    }
  }

  function shareMessage() {
    return (
      "Join me at Card Leo Rewards! " +
      "Shop, save and earn with eligible member benefits, " +
      "discounts and referral rewards.\n\n" +
      "Register using my personal referral link:\n" +
      state.referralLink
    );
  }

  function shareStatus(
    message,
    type = "info"
  ) {
    put(
      "referralShareStatus",
      message
    );

    setClass(
      "referralShareStatus",
      `referral-share-status ${type}`
    );
  }

  async function copyText(value) {
    if (!value) {
      throw new Error("Nothing to copy.");
    }

    if (
      navigator.clipboard &&
      window.isSecureContext
    ) {
      try {
        await navigator.clipboard.writeText(
          value
        );

        return;

      } catch {
        // Use the browser fallback below.
      }
    }

    const field = document.createElement(
      "textarea"
    );

    field.value = value;

    field.readOnly = true;

    field.style.position = "fixed";

    field.style.left = "-9999px";

    document.body.append(field);

    try {
      field.select();

      check(
        document.execCommand("copy")
      );

    } finally {
      field.remove();
    }
  }

  async function copyReferral(
    includeMessage = false
  ) {
    if (
      !canRecruit() ||
      !state.referralLink
    ) {
      return;
    }

    try {
      await copyText(
        includeMessage
          ? shareMessage()
          : state.referralLink
      );

      shareStatus(
        includeMessage
          ? "Referral message copied."
          : "Referral link copied.",
        "success"
      );

    } catch {
      shareStatus(
        "Unable to copy automatically. Select your referral link and copy it manually.",
        "error"
      );
    }
  }

  async function shareReferral() {
    if (
      !canRecruit() ||
      !state.referralLink
    ) {
      return;
    }

    if (!navigator.share) {
      return copyReferral(true);
    }

    try {
      await navigator.share({
        title: "Card Leo Rewards",

        text:
          "Join me at Card Leo Rewards. Shop, Save, Earn.",

        url:
          state.referralLink,
      });

      shareStatus(
        "Sharing completed.",
        "success"
      );

    } catch (error) {
      if (error.name !== "AbortError") {
        await copyReferral(true);
      }
    }
  }

  function textReferral() {
    if (
      !canRecruit() ||
      !state.referralLink
    ) {
      return;
    }

    const separator =
      /iPhone|iPad|iPod/i.test(
        navigator.userAgent
      )
        ? "&"
        : "?";

    window.location.href =
      `sms:${separator}body=` +
      encodeURIComponent(
        shareMessage()
      );
  }

  function emailReferral() {
    if (
      !canRecruit() ||
      !state.referralLink
    ) {
      return;
    }

    window.location.href =
      "mailto:?subject=" +
      encodeURIComponent(
        "Join Card Leo Rewards"
      ) +
      "&body=" +
      encodeURIComponent(
        shareMessage()
      );
  }


  /* ============================================================
     PRIVATE REFERRAL LEADERBOARD VALIDATION

     Only responses from the updated private API are accepted.
     Legacy global ranking responses are rejected.
  ============================================================ */

  function verifyPrivateNetwork(payload) {
    verifyOwnedPayload(payload);

    check(
      payload.authenticated === true &&
      payload.simulated === false &&
      canRecruit() &&
      payload.leaderboardScope === NETWORK_SCOPE &&
      payload.historicalLeaderboardScope === NETWORK_SCOPE &&
      payload.leaderboardBasis ===
        "recorded_direct_referral_awards" &&
      payload.historicalLeaderboardBasis ===
        "legacy_opening_balance_total" &&
      Array.isArray(payload.referrals) &&
      Array.isArray(payload.teamReferrals) &&
      Array.isArray(payload.leaderboard) &&
      Array.isArray(payload.historicalLeaderboard)
    );

    const ids = new Set([
      state.member.id,
    ]);

    const direct = payload.referrals;

    const team = payload.teamReferrals;

    for (const row of [...direct, ...team]) {
      check(
        typeof row?.id === "string" &&
        row.id.trim() &&
        !ids.has(row.id)
      );

      ids.add(row.id);
    }

    check(
      team.length === 0 ||
      direct.length > 0
    );

    const networkCount =
      direct.length + team.length;

    check(
      payload.leaderboardMemberCount ===
        networkCount
    );

    for (
      const rows of [
        payload.leaderboard,
        payload.historicalLeaderboard,
      ]
    ) {
      check(
        rows.length <= Math.min(
          networkCount,
          10
        )
      );

      const remaining = {
        direct: direct.length,
        team: team.length,
      };

      rows.forEach((row, index) => {
        check(
          row?.rank === index + 1 &&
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
      });
    }

    return networkCount;
  }


  /* ============================================================
     CURRENT PRIVATE LEADERBOARD
  ============================================================ */

  function buildCurrentTable(rows) {
    const table = node(
      "div",
      "table-wrap"
    );

    table.append(
      createHeader([
        "Rank",
        "Member",
        "Qualified",
        "Earnings",
      ])
    );

    for (const row of rows.slice(0, 5)) {
      check(
        validCount(row.approvedReferrals) &&
        validMoney(row.earnedAmount)
      );

      const line = node(
        "div",
        "table-row"
      );

      const rank = node("span");

      rank.append(
        node(
          "span",
          "rank-medal",
          row.rank
        )
      );

      const member = node(
        "span",
        "member-name"
      );

      member.append(
        node(
          "span",
          "avatar",
          initials(row.referralName)
        )
      );

      const details = node("span");

      details.append(
        node(
          "strong",
          "",
          row.referralName
        )
      );

      const relationship = node(
        "small",
        "referral-helper",

        row.relationship === "direct"
          ? "Direct Referral"
          : "Team Referral"
      );

      relationship.style.display = "block";

      details.append(relationship);

      member.append(details);

      line.append(
        rank,

        member,

        node(
          "span",
          "",
          row.approvedReferrals
        ),

        node(
          "span",
          "green-money",
          money(row.earnedAmount)
        )
      );

      table.append(line);
    }

    return table;
  }


  /* ============================================================
     HISTORICAL EARNINGS VALIDATION
  ============================================================ */

  function validHistoricalAmounts(row) {
    if (
      !validMoney(
        row?.historicalDirectEarnings
      ) ||
      !validMoney(
        row?.historicalTeamEarnings
      ) ||
      !validMoney(
        row?.historicalTotalReferralEarnings
      )
    ) {
      return false;
    }

    return (
      Math.round(
        row.historicalDirectEarnings * 100
      ) +

      Math.round(
        row.historicalTeamEarnings * 100
      ) ===

      Math.round(
        row.historicalTotalReferralEarnings * 100
      )
    );
  }


  /* ============================================================
     PRIVATE HISTORICAL LEADERBOARD
  ============================================================ */

  function buildHistoricalTable(rows) {
    const section = node(
      "div",
      "historical-private-network"
    );

    section.style.marginTop = "22px";

    const heading = node(
      "h3",
      "",
      "Historical Referral Earnings"
    );

    heading.style.color = "#edc86c";

    heading.style.marginBottom = "8px";

    section.append(heading);

    section.append(
      node(
        "p",
        "referral-helper",
        "Historical earnings recorded for members in your private referral network."
      )
    );

    const table = node(
      "div",
      "table-wrap"
    );

    table.append(
      createHeader([
        "Rank",
        "Member",
        "Direct / Team",
        "Historical Total",
      ])
    );

    for (const row of rows) {
      check(
        validHistoricalAmounts(row) &&
        row.historicalOnly === true &&
        [
          "pending_review",
          "reconciled",
        ].includes(
          row.reconciliationStatus
        )
      );

      const line = node(
        "div",
        "table-row"
      );

      const amount = node(
        "span",
        "green-money",
        money(
          row.historicalTotalReferralEarnings
        )
      );

      const review = node(
        "small",
        "",

        row.reconciliationStatus ===
          "pending_review"
          ? "Pending review"
          : "Reconciled"
      );

      review.style.display = "block";

      review.style.color = "#edc86c";

      amount.append(review);

      line.append(
        node(
          "span",
          "rank-medal",
          row.rank
        ),

        node(
          "span",
          "member-name",
          row.referralName
        ),

        node(
          "span",
          "",

          `${money(row.historicalDirectEarnings)} / ` +
          `${money(row.historicalTeamEarnings)}`
        ),

        amount
      );

      table.append(line);
    }

    section.append(table);

    return section;
  }


  /* ============================================================
     PRIVATE DASHBOARD LEADERBOARD

     Members without referrals receive an empty network message.
  ============================================================ */

  function renderLeaderboard(payload) {
    const target = $("leaderboardTable");

    if (!target) {
      return;
    }

    target.replaceChildren();

    replace("historicalLeaderboardTable");

    const count =
      verifyPrivateNetwork(payload);

    const fragment =
      document.createDocumentFragment();

    const panel = $("leaderboardPanel");

    const heading = panel?.querySelector("h2");

    if (heading) {
      heading.textContent =
        "My Referral Network";
    }

    const viewAll = panel?.querySelector(
      'a[href="/portal/leaderboard.html"]'
    );

    if (viewAll) {
      viewAll.hidden = count === 0;
    }

    if (count === 0) {
      const empty = node(
        "div",
        "empty-box"
      );

      const title = node(
        "h3",
        "",
        "Start Building Your Team"
      );

      title.style.color = "#edc86c";

      title.style.marginBottom = "10px";

      empty.append(
        title,

        node(
          "p",
          "referral-helper",
          "Your referral network is empty. Share your referral link to invite your first member."
        )
      );

      fragment.append(empty);

    } else {
      fragment.append(
        node(
          "p",
          "referral-helper",

          `${payload.referrals.length} direct referrals · ` +
          `${payload.teamReferrals.length} team referrals`
        )
      );

      if (payload.leaderboard.length) {
        fragment.append(
          buildCurrentTable(
            payload.leaderboard
          )
        );

      } else {
        fragment.append(
          messageBox(
            "No recorded direct rewards yet."
          )
        );
      }
    }

    /*
     * Personal historical earnings remain visible
     * independently of the network leaderboard.
     */

    if (
      validHistoricalAmounts(
        payload.summary
      ) &&
      payload.summary
        .historicalTotalReferralEarnings > 0
    ) {
      const s = payload.summary;

      fragment.append(
        node(
          "p",
          "referral-helper",

          "Your historical earnings · " +
          `Direct ${money(s.historicalDirectEarnings)} · ` +
          `Team ${money(s.historicalTeamEarnings)} · ` +
          `Total ${money(s.historicalTotalReferralEarnings)}`
        )
      );
    }

    if (
      count > 0 &&
      payload.historicalLeaderboardStatus ===
        "available" &&
      payload.historicalLeaderboard.length
    ) {
      fragment.append(
        buildHistoricalTable(
          payload.historicalLeaderboard
        )
      );
    }

    target.replaceChildren(fragment);
  }


  /* ============================================================
     REFERRAL STATISTICS
  ============================================================ */

  function renderStats(summary = {}) {
    const countFields = {
      totalReferrals:
        summary.totalReferrals ??
        summary.total_referrals,

      approvedReferrals:
        summary.approvedReferrals ??
        summary.approved_referrals,

      pendingReferrals:
        summary.pendingReferrals ??
        summary.pending_referrals,

      teamReferrals:
        summary.teamReferrals ??
        summary.team_referrals,
    };

    for (
      const [id, value] of Object.entries(
        countFields
      )
    ) {
      put(
        id,
        validCount(value)
          ? value
          : "—"
      );
    }

    const verified =
      summary.ledgerSource === "clr";

    setMoney(
      "directEarnings",

      verified
        ? summary.directEarnings ??
          summary.direct_earnings
        : null
    );

    setMoney(
      "teamEarnings",

      verified
        ? summary.teamEarnings ??
          summary.team_earnings
        : null
    );

    setMoney(
      "leaderboardTotal",

      verified
        ? summary.totalEarned ??
          summary.total_earned
        : null
    );
  }


  /* ============================================================
     REFERRAL TOWER
  ============================================================ */

  function renderFloors(payload = {}) {
    const container = $("towerFloors");

    if (!container) {
      return;
    }

    const floors =
      Array.isArray(payload.tower?.floors)
        ? payload.tower.floors.slice(0, MAX_FLOORS)
        : Array.from(
            { length: MAX_FLOORS },

            (_, index) => ({
              floor: index + 1,
              state: "empty",
              label: "Open Floor",
            })
          );

    const fragment =
      document.createDocumentFragment();

    const sorted = [...floors].sort(
      (a, b) =>
        Number(b.floor) - Number(a.floor)
    );

    for (const floor of sorted) {
      const type = text(
        floor.type ||
        floor.level
      ).toLowerCase();

      const status = text(
        floor.status ||
        floor.state,
        "locked"
      ).toLowerCase();

      let className = "tower-floor locked";

      if (type === "team") {
        className = "tower-floor team";

      } else if (type === "direct") {
        className = "tower-floor direct";

      } else if (
        [
          "earned",
          "approved",
          "registered",
          "active",
        ].includes(status)
      ) {
        className = "tower-floor earned";

      } else if (status === "pending") {
        className = "tower-floor pending";
      }

      const label = text(
        floor.label ||
        floor.name,

        status === "pending"
          ? "Pending Referral"
          : "Open Floor"
      );

      const verifiedAmount =
        floor.earningsVerifiedForThisFloor === true &&
        validMoney(floor.amount) &&
        floor.amount > 0;

      const value = verifiedAmount
        ? `+${money(floor.amount)}`
        : [
            "approved",
            "earned",
            "active",
            "registered",
          ].includes(status)
          ? "Registered"
          : titleCase(status);

      const row = node(
        "div",
        className
      );

      row.append(
        node(
          "span",
          "floor-number",
          floor.floor
        ),

        node(
          "span",
          "floor-name",
          label
        ),

        node(
          "span",
          "floor-money",
          value
        )
      );

      fragment.append(row);
    }

    container.replaceChildren(fragment);
  }


  /* ============================================================
     RECENT PERSONAL REFERRALS
  ============================================================ */

  function renderRecentReferrals(payload) {
    const target =
      $("recentReferralsTable");

    if (!target) {
      return;
    }

    const rows = Array.isArray(payload.referrals)
      ? payload.referrals
      : [];

    const fragment =
      document.createDocumentFragment();

    fragment.append(
      createHeader([
        "Type",
        "Member",
        "Status",
        "Recorded Reward",
      ])
    );

    if (!rows.length) {
      fragment.append(
        messageBox(
          "You have no recent referrals yet."
        )
      );
    }

    for (const referral of rows.slice(0, 5)) {
      const relationship = text(
        referral.relationship ||
        referral.level ||
        referral.type,
        "direct"
      ).toLowerCase();

      if (
        ![
          "direct",
          "team",
          "second_level",
        ].includes(relationship)
      ) {
        continue;
      }

      const display = text(
        referral.name ||
        referral.full_name ||
        referral.fullName,
        "New Member"
      );

      const status = text(
        referral.statusLabel ||
        referral.status,
        "Pending"
      );

      const amount =
        referral.rewardAmountAvailable === true &&
        validMoney(referral.amount)
          ? money(referral.amount)
          : "—";

      const row = node(
        "div",
        "table-row"
      );

      row.append(
        node(
          "span",
          "",

          relationship === "direct"
            ? "Direct"
            : "Team"
        ),

        node(
          "span",
          "member-name",
          display
        ),

        node(
          "span",
          "",
          titleCase(status)
        ),

        node(
          "span",
          "green-money",
          amount
        )
      );

      fragment.append(row);
    }

    target.replaceChildren(fragment);
  }


  /* ============================================================
     TEAM BUILDING BONUS
  ============================================================ */

  function renderBonusProgress(bonus = {}) {
    const qualified =
      bonus.qualifyingPersonalRecruits;

    if (
      bonus.qualificationPolicyReady !== true ||
      !validCount(qualified)
    ) {
      put(
        "bonusProgress",
        "Bonus qualification is awaiting verification. Signup counts alone do not confirm a $100 bonus."
      );

      return;
    }

    const next =
      (Math.floor(qualified / 10) + 1) * 10;

    const remaining = next - qualified;

    put(
      "bonusProgress",

      `${qualified} qualifying personal recruits. ` +
      `${remaining} more until your next $100 team-building milestone. ` +
      "Eligible bonuses are paid quarterly, subject to program rules."
    );
  }


  /* ============================================================
     VERIFIED REWARDS AND FOUNDER POOL
  ============================================================ */

  function renderRewards(payload) {
    verifyOwnedPayload(
      payload,
      true
    );

    const s = payload.summary;

    const requiredFields = [
      "availableRewardsBalance",
      "totalRewardsEarned",
      "totalRewardsPaid",
      "heldRewardsBalance",
      "reservedRewardsBalance",
      "processingRewardsBalance",
      "totalRecruitmentBonusEarned",
      "founderPoolAwarded",
      "founderPoolPending",
      "founderPoolPaid",
    ];

    for (const key of requiredFields) {
      check(validMoney(s[key]));
    }

    const reservedCents =
      Math.round(s.reservedRewardsBalance * 100) +
      Math.round(s.processingRewardsBalance * 100);

    check(
      Number.isSafeInteger(reservedCents)
    );

    setMoney(
      "currentBalance",
      s.availableRewardsBalance
    );

    setMoney(
      "totalEarned",
      s.totalRewardsEarned
    );

    setMoney(
      "heldRewards",
      s.heldRewardsBalance
    );

    setMoney(
      "reservedRewards",
      reservedCents / 100
    );

    setMoney(
      "paidRewards",
      s.totalRewardsPaid
    );

    setMoney(
      "recruitmentBonusEarned",
      s.totalRecruitmentBonusEarned
    );

    setMoney(
      "founderPoolAwarded",
      s.founderPoolAwarded
    );

    setMoney(
      "founderPoolPending",
      s.founderPoolPending
    );

    setMoney(
      "founderPoolPaid",
      s.founderPoolPaid
    );

    put(
      "rewardsStatus",
      "Recorded rewards are shown separately from your allowance card balance. Payout eligibility is verified separately."
    );
  }


  /* ============================================================
     MEMBER CARD PREVIEW
  ============================================================ */

  function renderMemberCard(payload) {
    check(
      payload.member?.id ===
        state.member?.id
    );

    const card = payload.card || {};

    const balance =
      payload.balance ||
      payload.allowance ||
      {};

    const readiness =
      payload.readiness || {};

    const lithic =
      payload.lithic || {};

    const lastFour = text(
      card.lastFour ||
      card.last_four
    );

    const masked = /^\d{4}$/.test(lastFour)
      ? `•••• •••• •••• ${lastFour}`
      : "•••• •••• •••• ••••";

    put(
      "myCardHolderName",
      fullName(payload.member).toUpperCase()
    );

    put(
      "myCardMaskedNumber",
      masked
    );

    const cardStatus = text(
      card.cardStatus ||
      card.card_status ||
      readiness.stage,
      "preparing"
    ).toLowerCase();

    const active = [
      "open",
      "active",
      "card_created",
    ].includes(cardStatus);

    setClass(
      "myCardStatusPill",

      active
        ? "my-card-status-pill active"
        : "my-card-status-pill"
    );

    put(
      "myCardStatusPill",

      active
        ? "Active"
        : readiness.stage === "ready_for_card"
          ? "Ready"
          : titleCase(cardStatus)
    );

    const verifiedBalance =
      balance.live === true &&
      [
        "lithic_card",
        "lithic_account",
      ].includes(balance.source) &&
      text(balance.currency, "USD")
        .toUpperCase() === "USD";

    setMoney(
      "myCardAvailableBalance",

      verifiedBalance
        ? balance.available
        : null
    );

    put(
      "myCardPendingBalance",

      "Pending: " +
      money(
        verifiedBalance
          ? balance.pending
          : null
      )
    );

    const type = text(
      card.cardType ||
      card.card_type
    );

    put(
      "myCardTypeMeta",

      type
        ? `Card: ${titleCase(type)}`
        : readiness.cardCreated
          ? "Card: Virtual"
          : "Card: Preparing"
    );

    put(
      "myCardProviderMeta",

      lithic.enabled
        ? "Provider: Lithic"
        : "Provider: Preparing"
    );

    put(
      "myCardPreviewMessage",

      readiness.message ||
      (
        readiness.cardCreated
          ? "Open My Card to review your allowance card."
          : "Your Card Leo digital allowance card is being prepared."
      )
    );

    put(
      "myCardPreviewNote",

      verifiedBalance
        ? "Open My Card for your verified card balance and recent activity."
        : "Your rewards balance remains separate from your allowance card balance."
    );
  }


  /* ============================================================
     LOAD AUTHENTICATED SESSION
  ============================================================ */

  async function loadSession(
    generation,
    signal
  ) {
    const data = await fetchJson(
      API.me,
      {},
      signal
    );

    if (!currentRequest(generation)) {
      return false;
    }

    const member = memberOf(data);

    if (
      data.authenticated === false &&
      !member?.id
    ) {
      const error = new Error(
        "Authentication required."
      );

      error.status = 401;

      throw error;
    }

    check(member?.id);

    const entitlements =
      verifiedEntitlements(data);

    check(
      data.authenticated === true ||
      data.requiresPayment === true ||
      data.requires_payment === true ||
      entitlements.membershipType === "founder"
    );

    state.member = member;

    state.entitlements = entitlements;

    state.sessionVerified = true;

    renderMembership();

    renderBenefitsStatus(data);

    if (!isActive()) {
      put(
        "rewardsStatus",
        "Membership review is required. Your referral team remains saved."
      );

      put(
        "towerStatus",
        "Referral access is unavailable while your membership requires review."
      );

      replace(
        "leaderboardTable",

        messageBox(
          "An active membership is required to view your referral network."
        )
      );

      return false;
    }

    return true;
  }


  /* ============================================================
     LOAD MEMBER OVERVIEW
  ============================================================ */

  async function loadOverview(
    generation,
    signal
  ) {
    try {
      const payload = await fetchJson(
        API.overview,
        {},
        signal
      );

      if (!currentRequest(generation)) {
        return;
      }

      verifyOwnedPayload(payload);

      state.member = {
        ...state.member,
        ...memberOf(payload),
      };

      renderMembership();

      renderBenefitsStatus(payload);

    } catch {
      // Preserve verified session information.
    }
  }


  /* ============================================================
     LOAD PERSONAL REFERRALS
  ============================================================ */

  async function loadReferrals(
    generation,
    signal
  ) {
    try {
      const payload = await fetchJson(
        API.referrals,
        {},
        signal
      );

      if (!currentRequest(generation)) {
        return;
      }

      verifyOwnedPayload(payload);

      check(
        payload.summary?.ledgerSource === "clr"
      );

      renderStats(payload.summary);

      renderFloors(payload);

      renderRecentReferrals(payload);

      renderBonusProgress(
        payload.recruitmentBonus
      );

      if (
        payload.member?.referralCode ||
        payload.member?.referral_code
      ) {
        updateReferralLink(
          payload.member
        );
      }

      put(
        "towerStatus",
        "Your verified referral information is up to date."
      );

    } catch {
      if (!currentRequest(generation)) {
        return;
      }

      renderStats();

      renderFloors();

      renderBonusProgress();

      replace(
        "recentReferralsTable",

        messageBox(
          "Your referral information is temporarily unavailable."
        )
      );

      put(
        "towerStatus",
        "Referral information could not be verified. Your saved team has not changed."
      );
    }
  }


  /* ============================================================
     LOAD PRIVATE REFERRAL LEADERBOARD

     No global fallback is permitted.
  ============================================================ */

  async function loadPrivateLeaderboard(
    generation,
    signal
  ) {
    try {
      const payload = await fetchJson(
        API.leaderboard,
        {},
        signal
      );

      if (!currentRequest(generation)) {
        return;
      }

      renderLeaderboard(payload);

    } catch {
      if (!currentRequest(generation)) {
        return;
      }

      replace("historicalLeaderboardTable");

      replace(
        "leaderboardTable",

        messageBox(
          "Your private referral network is temporarily unavailable. Please refresh."
        )
      );

      const viewAll = $("leaderboardPanel")
        ?.querySelector(
          'a[href="/portal/leaderboard.html"]'
        );

      if (viewAll) {
        viewAll.hidden = true;
      }
    }
  }


  /* ============================================================
     LOAD VERIFIED REWARD BALANCES
  ============================================================ */

  async function loadRewards(
    generation,
    signal
  ) {
    try {
      const payload = await fetchJson(
        API.rewards,
        {},
        signal
      );

      if (!currentRequest(generation)) {
        return;
      }

      renderRewards(payload);

    } catch {
      if (!currentRequest(generation)) {
        return;
      }

      for (
        const id of [
          "currentBalance",
          "totalEarned",
          "heldRewards",
          "reservedRewards",
          "paidRewards",
          "recruitmentBonusEarned",
          "founderPoolAwarded",
          "founderPoolPending",
          "founderPoolPaid",
        ]
      ) {
        setMoney(id, null);
      }

      put(
        "rewardsStatus",
        "Your verified rewards are temporarily unavailable. Your saved financial records have not changed."
      );
    }
  }


  /* ============================================================
     LOAD DIGITAL ALLOWANCE CARD
  ============================================================ */

  async function loadMemberCard(
    generation,
    signal
  ) {
    try {
      const payload = await fetchJson(
        API.memberCard,
        {},
        signal
      );

      if (!currentRequest(generation)) {
        return;
      }

      renderMemberCard(payload);

    } catch {
      if (!currentRequest(generation)) {
        return;
      }

      setMoney(
        "myCardAvailableBalance",
        null
      );

      put(
        "myCardPendingBalance",
        "Pending: Unavailable"
      );

      put(
        "myCardStatusPill",
        "Unavailable"
      );

      put(
        "myCardPreviewMessage",
        "Card information could not be verified. Open My Card or refresh to try again."
      );

      put(
        "myCardPreviewNote",
        "Your saved rewards balance has not changed."
      );
    }
  }


  /* ============================================================
     DASHBOARD REFRESH
  ============================================================ */

  async function refreshDashboard() {
    if (state.loggingOut) {
      return;
    }

    if (state.refreshPromise) {
      return state.refreshPromise;
    }

    clearPrivateData();

    const generation = state.generation;

    const controller = new AbortController();

    state.controller = controller;

    const signal = controller.signal;

    setDisabled(
      "refreshDashboardButton",
      true
    );

    put(
      "towerStatus",
      "Checking your referral network…"
    );

    put(
      "rewardsStatus",
      "Checking your verified rewards…"
    );

    put(
      "benefitsStatus",
      "Checking your benefits access…"
    );

    replace(
      "leaderboardTable",

      messageBox(
        "Loading your private referral network…"
      )
    );

    replace(
      "recentReferralsTable",

      messageBox(
        "Checking your saved referrals…"
      )
    );

    const promise = (async () => {
      try {
        const active = await loadSession(
          generation,
          signal
        );

        if (
          !active ||
          !currentRequest(generation)
        ) {
          return;
        }

        state.hasLoaded = true;

        const tasks = [
          loadOverview(
            generation,
            signal
          ),

          loadRewards(
            generation,
            signal
          ),

          loadMemberCard(
            generation,
            signal
          ),
        ];

        if (canRecruit()) {
          tasks.push(
            loadReferrals(
              generation,
              signal
            ),

            loadPrivateLeaderboard(
              generation,
              signal
            )
          );

        } else {
          replace(
            "leaderboardTable",

            messageBox(
              "Referral access is unavailable for this membership."
            )
          );

          replace(
            "recentReferralsTable"
          );
        }

        await Promise.allSettled(tasks);

      } catch (error) {
        if (!currentRequest(generation)) {
          return;
        }

        if (error.status === 401) {
          const signedOut =
            await confirmLoggedOut();

          if (
            signedOut &&
            currentRequest(generation)
          ) {
            clearPrivateData();

            window.location.replace(
              "/login.html"
            );

            return;
          }
        }

        put(
          "membershipDetails",
          "Your membership could not be verified. Please refresh or contact support."
        );

        put(
          "memberTierBadge",
          "Verification unavailable"
        );

        put(
          "benefitsStatus",
          "Benefits verification is temporarily unavailable."
        );

        put(
          "towerStatus",
          "Your dashboard could not be verified. Please refresh."
        );

        replace(
          "leaderboardTable",

          messageBox(
            "Private referral information is unavailable."
          )
        );

      } finally {
        if (currentRequest(generation)) {
          setDisabled(
            "refreshDashboardButton",
            false
          );
        }
      }
    })();

    state.refreshPromise = promise;

    try {
      await promise;

    } finally {
      if (state.refreshPromise === promise) {
        state.refreshPromise = null;
      }
    }
  }


  /* ============================================================
     BILLING PORTAL
  ============================================================ */

  function openBillingPortal() {
    window.location.href =
      API.billingPortal;
  }


  /* ============================================================
     SECURE LOGOUT
  ============================================================ */

  async function logout() {
    if (state.loggingOut) {
      return;
    }

    state.loggingOut = true;

    const button = $("logoutButton");

    const original = button?.textContent;

    setDisabled(
      "logoutButton",
      true
    );

    put(
      "logoutButton",
      "Logging out…"
    );

    clearPrivateData();

    state.refreshPromise = null;

    try {
      await fetchJson(
        API.logout,
        {
          method: "POST",
        }
      );

      window.location.replace(
        "/login.html"
      );

    } catch {
      state.loggingOut = false;

      setDisabled(
        "logoutButton",
        false
      );

      put(
        "logoutButton",
        original || "Logout"
      );

      put(
        "towerStatus",
        "Sign out could not be confirmed. Please try again."
      );

      await refreshDashboard();
    }
  }


  /* ============================================================
     EVENT HANDLERS
  ============================================================ */

  function bindButton(
    id,
    handler
  ) {
    $(id)?.addEventListener(
      "click",

      event => {
        event.preventDefault();

        handler();
      }
    );
  }

  function bindEvents() {
    if (state.eventsBound) {
      return;
    }

    state.eventsBound = true;

    bindButton(
      "copyReferralButton",
      () => copyReferral(false)
    );

    bindButton(
      "copyReferralTextButton",
      () => copyReferral(true)
    );

    bindButton(
      "textReferralButton",
      textReferral
    );

    bindButton(
      "emailReferralButton",
      emailReferral
    );

    bindButton(
      "shareReferralButton",
      shareReferral
    );

    bindButton(
      "promoShareButton",
      shareReferral
    );

    bindButton(
      "refreshDashboardButton",
      refreshDashboard
    );

    bindButton(
      "billingPortalButton",
      openBillingPortal
    );

    bindButton(
      "logoutButton",
      logout
    );


    /* ----------------------------------------------------------
       AUTHENTICATION READY
    ---------------------------------------------------------- */

    window.addEventListener(
      "cardleo:auth-ready",

      () => {
        if (
          !state.hasLoaded &&
          !state.refreshPromise &&
          !state.loggingOut
        ) {
          refreshDashboard();
        }
      }
    );


    /* ----------------------------------------------------------
       AUTHENTICATION FAILURE
    ---------------------------------------------------------- */

    window.addEventListener(
      "cardleo:auth-failed",

      () => {
        clearPrivateData();

        state.refreshPromise = null;

        if (!state.loggingOut) {
          refreshDashboard();
        }
      }
    );


    /* ----------------------------------------------------------
       CLEAR PRIVATE INFORMATION WHEN LEAVING
    ---------------------------------------------------------- */

    window.addEventListener(
      "pagehide",

      () => {
        clearPrivateData();

        state.refreshPromise = null;
      }
    );


    /* ----------------------------------------------------------
       BROWSER BACK/FORWARD CACHE
    ---------------------------------------------------------- */

    window.addEventListener(
      "pageshow",

      event => {
        if (
          event.persisted &&
          !state.loggingOut
        ) {
          refreshDashboard();
        }
      }
    );
  }


  /* ============================================================
     DASHBOARD INITIALIZATION
  ============================================================ */

  function bootDashboard() {
    if (
      window.CardLeoDashboard?.version === VERSION
    ) {
      return;
    }

    /*
     * Older dashboards with an existing inline controller
     * must not initialize another complete controller.
     */

    if (
      document.body?.dataset?.dashboardVersion ===
        "34" &&

      document.body.dataset.dashboardController !==
        "external"
    ) {
      return;
    }

    if (
      !$("towerFloors") &&
      !$("currentBalance") &&
      !$("leaderboardTable")
    ) {
      return;
    }

    window.CardLeoDashboard = Object.freeze({
      version: VERSION,

      mode: "external",

      leaderboardScope:
        NETWORK_SCOPE,

      refresh:
        refreshDashboard,
    });

    bindEvents();

    renderStats();

    renderFloors();

    updateShareButtons();

    refreshDashboard();
  }


  /* ============================================================
     AUTOMATIC START
  ============================================================ */

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",

      bootDashboard,

      {
        once: true,
      }
    );

  } else {
    bootDashboard();
  }
})();