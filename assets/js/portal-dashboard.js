// assets/js/portal-dashboard.js
// File 85 — verified dashboard and historical leaderboard.
// File 34 already owns an inline controller. Do not bind a second controller there.
// For an intentional external-only template, remove that inline controller and
// set data-dashboard-controller="external" before loading this file once.

(() => {
  "use strict";

  function historicalLeaderboardMarkup(payload) {
    if (
      payload?.historicalLeaderboardBasis !== "legacy_opening_balance_total" ||
      payload.historicalLeaderboardStatus !== "available" ||
      !Array.isArray(payload.historicalLeaderboard)
    ) {
      return '<p class="referral-helper">Historical leaderboard is temporarily unavailable.</p>';
    }

    const validAmount = value =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      Number.isSafeInteger(Math.round(value * 100)) &&
      Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;

    const format = value => new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(value);

    const escape = value => String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

    const validBreakdown = row =>
      row &&
      validAmount(row.historicalDirectEarnings) &&
      validAmount(row.historicalTeamEarnings) &&
      validAmount(row.historicalTotalReferralEarnings) &&
      Math.round(row.historicalDirectEarnings * 100) +
        Math.round(row.historicalTeamEarnings * 100) ===
        Math.round(row.historicalTotalReferralEarnings * 100);

    const rows = payload.historicalLeaderboard.slice(0, 10);
    if (rows.some(row => !validBreakdown(row) ||
        row.historicalOnly !== true ||
        !["pending_review", "reconciled"].includes(row.reconciliationStatus) ||
        !Number.isSafeInteger(row.rank) || row.rank < 1)) {
      return '<p class="referral-helper">Historical leaderboard is temporarily unavailable.</p>';
    }

    const summary = payload.summary;
    const own = validBreakdown(summary)
      ? `<p class="referral-helper">Your historical earnings:
          Direct ${escape(format(summary.historicalDirectEarnings))} ·
          Team ${escape(format(summary.historicalTeamEarnings))} ·
          Total ${escape(format(summary.historicalTotalReferralEarnings))}</p>`
      : "";

    return `
      <div style="margin-top:18px">
        <h3 style="color:#edc86c;margin-bottom:8px">Historical Referral Earnings</h3>
        <p class="referral-helper">Saved earnings before the ledger transition. Pending reconciliation where indicated.</p>
        ${own}
        <div class="table-wrap">
          <div class="table-row header">
            <span>Rank</span><span>Member</span><span>Direct / Team</span><span>Historical total</span>
          </div>
          ${rows.length ? rows.map(row => `
            <div class="table-row">
              <span><span class="rank-medal">${escape(row.rank)}</span></span>
              <span class="member-name">${escape(row.referralName || "Card Leo Member")}</span>
              <span>${escape(format(row.historicalDirectEarnings))} / ${escape(format(row.historicalTeamEarnings))}</span>
              <span class="green-money">${escape(format(row.historicalTotalReferralEarnings))}
                <small style="display:block;color:#edc86c">${row.reconciliationStatus === "pending_review" ? "Pending review" : "Reconciled"}</small>
              </span>
            </div>`).join("") : '<div class="empty-box">No historical earnings recorded.</div>'}
        </div>
      </div>`;
  }

  function bindInlineHistory() {
    const target = document.getElementById("historicalLeaderboardTable");
    if (target?.dataset?.historicalDashboard !== "85") return;

    let controller;
    let generation = 0;

    function clear() {
      generation += 1;
      controller?.abort();
      target.textContent = "";
    }

    async function refresh() {
      clear();
      const requestGeneration = generation;
      controller = new AbortController();
      const requestController = controller;
      const timer = setTimeout(() => requestController.abort(), 12000);
      try {
        const response = await fetch("/api/portal/referral-tower", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: requestController.signal,
          headers: { Accept: "application/json" },
        });
        const result = await response.json();
        const payload = result?.data ?? result;
        if (
          !response.ok || result?.success === false || result?.ok === false ||
          payload?.authenticated !== true ||
          payload.entitlements?.canAccessPortal !== true ||
          payload.entitlements?.canRecruit !== true ||
          payload.leaderboardBasis !== "recorded_direct_referral_awards"
        ) throw new Error("Leaderboard unavailable");

        if (requestGeneration === generation) {
          target.innerHTML = historicalLeaderboardMarkup(payload);
        }
      } catch {
        if (requestGeneration === generation) {
          target.textContent = "Historical leaderboard is temporarily unavailable.";
        }
      } finally {
        clearTimeout(timer);
      }
    }

    document.getElementById("refreshDashboardButton")?.addEventListener("click", refresh);
    document.getElementById("logoutButton")?.addEventListener("click", clear, { capture: true });
    window.addEventListener("cardleo:auth-ready", refresh);
    window.addEventListener("cardleo:auth-failed", clear);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", event => {
      if (event.persisted) refresh();
    });
    refresh();
  }

  function bootDashboard() {
    if (window.CardLeoDashboard?.version === "85") return;

    const body = document.body;

    if (
      body?.dataset?.dashboardVersion === "34" &&
      body.dataset.dashboardController !== "external"
    ) {
      window.CardLeoDashboard = Object.freeze({
        version: "85",
        mode: "inline-34"
      });

      bindInlineHistory();
      return;
    }

    if (
      !document.getElementById("towerFloors") &&
      !document.getElementById("currentBalance")
    ) {
      return;
    }

    const API = {
      me: "/api/auth/me",
      overview: "/api/portal/overview",
      referrals: "/api/referrals/me",
      leaderboard: "/api/portal/referral-tower",
      referralTower: "/api/portal/referral-tower",
      rewards: "/api/portal/rewards",
      logout: "/api/auth/logout",
      billingPortal: "/api/billing/portal",
      memberCard: "/api/cards/member-card"
    };

    const els = {
      membershipDetails:
        document.getElementById("membershipDetails"),

      membershipAction:
        document.getElementById("membershipAction"),

      founderMembershipPanel:
        document.getElementById("founderMembershipPanel"),

      founderMembershipDetails:
        document.getElementById("founderMembershipDetails"),

      heldRewards:
        document.getElementById("heldRewards"),

      reservedRewards:
        document.getElementById("reservedRewards"),

      paidRewards:
        document.getElementById("paidRewards"),

      recruitmentBonusEarned:
        document.getElementById("recruitmentBonusEarned"),

      bonusProgress:
        document.getElementById("bonusProgress"),

      founderPoolAwarded:
        document.getElementById("founderPoolAwarded"),

      founderPoolPending:
        document.getElementById("founderPoolPending"),

      founderPoolPaid:
        document.getElementById("founderPoolPaid"),

      rewardsStatus:
        document.getElementById("rewardsStatus"),

      refreshDashboardButton:
        document.getElementById("refreshDashboardButton"),

      memberName:
        document.getElementById("memberName"),

      memberTierBadge:
        document.getElementById("memberTierBadge"),

      referralLink:
        document.getElementById("referralLink"),

      copyReferralButton:
        document.getElementById("copyReferralButton"),

      shareReferralButton:
        document.getElementById("shareReferralButton"),

      textReferralButton:
        document.getElementById("textReferralButton"),

      emailReferralButton:
        document.getElementById("emailReferralButton"),

      copyReferralTextButton:
        document.getElementById("copyReferralTextButton"),

      referralShareStatus:
        document.getElementById("referralShareStatus"),

      promoShareButton:
        document.getElementById("promoShareButton"),

      billingPortalButton:
        document.getElementById("billingPortalButton"),

      currentBalance:
        document.getElementById("currentBalance"),

      towerFloors:
        document.getElementById("towerFloors"),

      towerStatus:
        document.getElementById("towerStatus"),

      totalReferrals:
        document.getElementById("totalReferrals"),

      pendingReferrals:
        document.getElementById("pendingReferrals"),

      approvedReferrals:
        document.getElementById("approvedReferrals"),

      teamReferrals:
        document.getElementById("teamReferrals"),

      totalEarned:
        document.getElementById("totalEarned"),

      directEarnings:
        document.getElementById("directEarnings"),

      teamEarnings:
        document.getElementById("teamEarnings"),

      leaderboardTotal:
        document.getElementById("leaderboardTotal"),

      leaderboardTable:
        document.getElementById("leaderboardTable"),

      recentReferralsTable:
        document.getElementById("recentReferralsTable"),

      logoutButton:
        document.getElementById("logoutButton"),

      benefitsPanel:
        document.getElementById("benefitsPanel"),

      benefitsTitle:
        document.getElementById("benefitsTitle"),

      benefitsSubtitle:
        document.getElementById("benefitsSubtitle"),

      benefitsStatus:
        document.getElementById("benefitsStatus"),

      openBenefitsButton:
        document.getElementById("openBenefitsButton"),

      myCardPreview:
        document.getElementById("myCardPreview"),

      myCardStatusPill:
        document.getElementById("myCardStatusPill"),

      myCardMaskedNumber:
        document.getElementById("myCardMaskedNumber"),

      myCardHolderName:
        document.getElementById("myCardHolderName"),

      myCardAvailableBalance:
        document.getElementById("myCardAvailableBalance"),

      myCardPendingBalance:
        document.getElementById("myCardPendingBalance"),

      myCardTypeMeta:
        document.getElementById("myCardTypeMeta"),

      myCardProviderMeta:
        document.getElementById("myCardProviderMeta"),

      myCardPreviewMessage:
        document.getElementById("myCardPreviewMessage"),

      myCardPreviewNote:
        document.getElementById("myCardPreviewNote"),

      openMyCardButton:
        document.getElementById("openMyCardButton")
    };

    const state = {
      overview: null,
      referralPayload: null,
      eventsBound: false,
      entitlements: null,
      rewardsPayload: null,
      refreshPromise: null,
      sessionPromise: null,
      sessionVerified: false,
      member: null,
      access: null,
      referralsPayload: null,
      leaderboardPayload: null,
      memberCardPayload: null,
      isRedirecting: false,
      hasLoaded: false
    };

    function normalizeText(value, fallback = "") {
      const text = String(value ?? "").trim();
      return text || fallback;
    }

    function normalizeEmail(value) {
      return normalizeText(value).toLowerCase();
    }

    function money(value) {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        !Number.isSafeInteger(Math.round(value * 100)) ||
        Math.abs(
          value * 100 - Math.round(value * 100)
        ) > 0.000001
      ) {
        return "—";
      }

      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD"
      }).format(value);
    }

    function escapeHtml(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll("\"", "&quot;")
        .replaceAll("'", "&#39;");
    }

    function unwrap(payload) {
      if (!payload || typeof payload !== "object") {
        return {};
      }

      return payload.data && typeof payload.data === "object"
        ? payload.data
        : payload;
    }

    function titleCase(value) {
      return String(value || "")
        .replace(/[_-]+/g, " ")
        .split(/\s+/)
        .filter(Boolean)
        .map(
          part =>
            part.charAt(0).toUpperCase() +
            part.slice(1).toLowerCase()
        )
        .join(" ");
    }

    function formatDate(value) {
      if (!value) return "—";

      const date = new Date(value);

      if (Number.isNaN(date.getTime())) return "—";

      return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "America/New_York"
      }).format(date);
    }

    function isObject(value) {
      return Boolean(value) &&
        typeof value === "object" &&
        !Array.isArray(value);
    }

    function getTier(member) {
      return normalizeText(
        member?.tier_name ||
        member?.tierName ||
        member?.membership_tier ||
        member?.membershipTier ||
        member?.tier,
        "Member"
      );
    }

    async function redirectToLogin() {
      return redirectToLoginOnlyIfActuallyLoggedOut(
        "dashboard authentication check"
      );
    }

    function getRows(payload, keys) {
      for (const key of keys) {
        if (Array.isArray(payload?.[key])) {
          return payload[key];
        }
      }

      return [];
    }

    function renderDefaultFloors(summary = {}) {
      return renderFloors(
        {
          tower: {
            floors: defaultFloors(summary)
          }
        },
        summary
      );
    }

    async function loadReferralTower() {
      return loadReferralDashboard();
    }

    async function fetchJson(url, options = {}) {
      const controller = new AbortController();

      const timer = setTimeout(
        () => controller.abort(),
        25000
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
              ? { "Content-Type": "application/json" }
              : {}),

            ...(options.headers || {})
          }
        });

        const payload = await response.json().catch(() => null);

        if (
          !response.ok ||
          !payload ||
          payload.success === false ||
          payload.ok === false
        ) {
          const error = new Error(
            "The requested information could not be verified."
          );

          error.status = response.status;
          error.payload = payload;

          throw error;
        }

        return unwrap(payload);
      } finally {
        clearTimeout(timer);
      }
    }

    async function checkStillAuthenticated() {
      try {
        const data = await fetchJson(API.me);

        if (data.authenticated === true) {
          return true;
        }

        if (
          data.requiresPayment === true ||
          data.requires_payment === true ||
          data.entitlements?.membershipType === "founder" ||
          data.member?.entitlements?.membershipType === "founder"
        ) {
          return true;
        }

        return data.authenticated === false
          ? false
          : null;
      } catch (error) {
        return error.status === 401
          ? false
          : null;
      }
    }

    async function redirectToLoginOnlyIfActuallyLoggedOut(
      reason = ""
    ) {
      if (state.isRedirecting) return;

      const authenticated = await checkStillAuthenticated();

      if (authenticated !== false) {
        setTowerStatus(
          "Membership verification is temporarily unavailable. Please refresh; your team remains saved.",
          "error"
        );

        return;
      }

      state.isRedirecting = true;

      window.location.replace(
        "/login.html?next=" +
        encodeURIComponent(
          window.location.pathname +
          window.location.search
        )
      );
    }

    function getFullName(member) {
      const full =
        normalizeText(member?.fullName) ||
        normalizeText(member?.full_name) ||
        normalizeText(member?.name);

      if (full) {
        return full;
      }

      const first = normalizeText(
        member?.firstName ||
        member?.first_name
      );

      const last = normalizeText(
        member?.lastName ||
        member?.last_name
      );

      return [first, last].filter(Boolean).join(" ") ||
        "Card Leo Member";
    }

    function getFirstName(member) {
      return (
        normalizeText(
          member?.firstName ||
          member?.first_name
        ) ||
        getFullName(member).split(/\s+/)[0] ||
        "Member"
      );
    }

    function getStatus(member) {
      return normalizeText(
        member?.membership_status ||
        member?.membershipStatus ||
        member?.status ||
        member?.member_status ||
        ""
      ).toLowerCase();
    }

    function getPaymentStatus(member) {
      return normalizeText(
        member?.payment_status ||
        member?.paymentStatus ||
        ""
      ).toLowerCase();
    }

    function isPaidActive(member) {
      const e = state.entitlements;

      return Boolean(
        state.sessionVerified &&
        member &&
        member.id === state.member?.id &&
        e &&
        e.membershipActive === true &&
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

    function verifiedEntitlements(source) {
      const e =
        source?.entitlements ||
        source?.member?.entitlements;

      if (
        !e ||
        !["regular", "founder"].includes(e.membershipType) ||
        [
          "membershipActive",
          "canAccessPortal",
          "canUseBenefits",
          "canRecruit",
          "isLifetimeFounder",
          "requiresMonthlyPayment"
        ].some(key => typeof e[key] !== "boolean")
      ) {
        throw new Error(
          "Membership information is unavailable."
        );
      }

      return e;
    }

    function verifyOwnedPayload(payload, financial = false) {
      const e = verifiedEntitlements(payload);

      const member =
        payload.member ||
        payload.profile ||
        payload.user;

      if (
        !state.sessionVerified ||
        !member ||
        member.id !== state.member?.id ||
        [
          "membershipType",
          "isLifetimeFounder",
          "membershipActive",
          "canAccessPortal",
          "canRecruit",
          "canUseBenefits",
          "requiresMonthlyPayment"
        ].some(key => e[key] !== state.entitlements[key]) ||
        (
          e.membershipType === "founder" &&
          e.founderState !== state.entitlements.founderState
        ) ||
        (
          financial &&
          (
            payload.ledgerSource !== "clr" ||
            payload.summary?.ledgerSource !== "clr"
          )
        )
      ) {
        throw new Error(
          "This dashboard response could not be verified."
        );
      }

      return payload;
    }

    function setMoney(element, value) {
      if (element) {
        element.textContent = money(value);
      }
    }

    function renderMembership() {
      const e = state.entitlements;
      const founder = e?.membershipType === "founder";
      const active = isPaidActive(state.member);

      if (els.membershipAction) {
        els.membershipAction.hidden = active;

        els.membershipAction.href = founder
          ? "/founders.html"
          : "/portal/billing.html";

        els.membershipAction.textContent = founder
          ? "Review Founder Membership"
          : "Review Membership";
      }

      if (els.membershipDetails) {
        els.membershipDetails.textContent = active
          ? founder
            ? "Lifetime Founder • $1,000 one-time membership • No $25 enrollment or $20 monthly membership charge."
            : "Regular membership • $25 one-time enrollment • $20 monthly membership."
          : founder
            ? "Your founder membership needs review. No regular enrollment or monthly charge is requested here. Contact support if payment is already complete."
            : "Your membership needs review before benefits and recruiting are available. Your referral team remains saved; billing can confirm any missed monthly payments.";
      }

      if (els.founderMembershipPanel) {
        els.founderMembershipPanel.hidden = !(
          founder &&
          e.isLifetimeFounder &&
          active
        );
      }

      if (els.founderMembershipDetails) {
        els.founderMembershipDetails.textContent =
          founder && e.isLifetimeFounder
            ? `Permanent founder state: ${normalizeText(e.founderState, "Under review")} • Seat ${Number.isInteger(e.founderSeatNumber) ? e.founderSeatNumber : "Under review"} of 100. Founders may recruit and earn qualifying referral rewards and recruitment bonuses.`
            : "";
      }

      const canShare =
        active &&
        e?.canRecruit === true &&
        Boolean(getCurrentReferralLink());

      for (const key of [
        "copyReferralButton",
        "shareReferralButton",
        "textReferralButton",
        "emailReferralButton",
        "copyReferralTextButton",
        "promoShareButton"
      ]) {
        if (els[key]) {
          els[key].disabled = !canShare;
        }
      }
    }

    function getAccessData(source = {}) {
      const access = source.access || {};

      const member =
        source.member ||
        source.profile ||
        source.user ||
        source ||
        {};

      const memberStatus =
        normalizeText(access.amt_member_status) ||
        normalizeText(access.member_status) ||
        normalizeText(access.memberStatus) ||
        normalizeText(member.access_member_status) ||
        normalizeText(member.accessMemberStatus) ||
        "pending";

      const memberIdentifier =
        normalizeText(access.member_identifier) ||
        normalizeText(access.memberIdentifier) ||
        normalizeText(access.memberCustomerIdentifier) ||
        normalizeText(access.member_customer_identifier) ||
        normalizeText(member.access_member_identifier) ||
        normalizeText(member.accessMemberIdentifier) ||
        normalizeText(member.access_member_key) ||
        normalizeText(member.member_customer_identifier);

      const suspended = [
        "SUSPEND",
        "SUSPENDED"
      ].includes(memberStatus.toUpperCase());

      // A saved OPEN record is enrollment metadata,
      // not confirmation that the live catalog works.
      const catalogReady =
        !suspended &&
        (
          access.catalog_ready === true ||
          source.accessCatalog?.loaded === true
        );

      return {
        memberStatus,
        memberIdentifier,
        suspended,
        catalogReady,

        syncError:
          normalizeText(access.sync_error) ||
          normalizeText(member.access_sync_error) ||
          normalizeText(member.accessSyncError),

        syncedAt:
          access.synced_at ||
          access.access_synced_at ||
          member.access_synced_at ||
          member.accessSyncedAt ||
          null
      };
    }

    function renderBenefitsStatus(source = {}) {
      if (!els.benefitsStatus) {
        return;
      }

      const member =
        state.member ||
        source.member ||
        source.profile ||
        source.user;

      const access = getAccessData(source);

      state.access = access;

      if (els.openBenefitsButton) {
        els.openBenefitsButton.textContent = "Open My Benefits";
        els.openBenefitsButton.href = "/portal/benefits.html";
      }

      if (!member || !Object.keys(member).length) {
        els.benefitsStatus.className = "benefits-status";

        els.benefitsStatus.textContent =
          "Checking your membership and benefits access...";

        return;
      }

      if (!state.sessionVerified || !state.entitlements) {
        els.benefitsStatus.className = "benefits-status";

        els.benefitsStatus.textContent =
          "Benefits access is awaiting membership verification.";

        return;
      }

      if (
        !isPaidActive(member) ||
        state.entitlements.canUseBenefits !== true
      ) {
        const founder =
          state.entitlements.membershipType === "founder";

        els.benefitsStatus.className = "benefits-status error";

        els.benefitsStatus.textContent = founder
          ? "Your founder benefits access needs review. Contact support; regular monthly charges do not apply to founder membership."
          : "Benefits are unavailable while your membership needs review. Your referral team remains saved.";

        if (els.openBenefitsButton) {
          els.openBenefitsButton.textContent = founder
            ? "Review Founder Membership"
            : "Review Membership";

          els.openBenefitsButton.href = founder
            ? "/founders.html"
            : "/portal/billing.html";
        }

        return;
      }

      if (access.suspended) {
        els.benefitsStatus.className = "benefits-status error";

        els.benefitsStatus.textContent =
          "Your Card Leo membership is active, but your Access record is suspended. Contact support to review your benefits access.";

        return;
      }

      if (access.catalogReady) {
        els.benefitsStatus.className = "benefits-status success";

        els.benefitsStatus.textContent =
          "Your membership is active and the Access offers catalog loaded successfully. Open Benefits to browse offers. Travel availability is checked separately on the Travel page.";

        return;
      }

      els.benefitsStatus.className = "benefits-status";

      els.benefitsStatus.textContent =
        "Your Card Leo membership is active. Open Benefits to check the current Access offers catalog, or open Travel to start a travel session. Availability is confirmed on each page.";
    }

    function getPreferredBaseUrl() {
      return "https://www.cardleorewards.com";
    }

    function cleanReferralCode(value) {
      const raw = String(value || "").trim();

      if (!raw) {
        return "";
      }

      try {
        const parsed = new URL(raw);

        const fromUrl =
          parsed.searchParams.get("ref") ||
          parsed.searchParams.get("referral") ||
          parsed.searchParams.get("referral_code") ||
          parsed.searchParams.get("sponsor") ||
          parsed.searchParams.get("code") ||
          "";

        if (fromUrl) {
          return cleanReferralCode(fromUrl);
        }
      } catch {}

      return raw
        .replace(/^https?:\/\/[^?]+\/&#x73;ignup(?:\.&#x68;tml)?\?&#x72;ef=/i, "")
        .replace(/^https?:\/\/[^?]+\/&#x6A;oin(?:\.&#x68;tml)?\?&#x72;ef=/i, "")
        .replace(/^ref=/i, "")
        .replace(/^referral=/i, "")
        .replace(/^referral_code=/i, "")
        .replace(/^sponsor=/i, "")
        .replace(/^code=/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9._@-]/g, "");
    }

    function getReferralCode(member) {
      // Use only the saved member code returned by a verified API.
      return cleanReferralCode(
        member?.referral_code ||
        member?.referralCode
      );
    }

    function getReferralLink(member) {
      const code = getReferralCode(member);

      if (!code) return "";

      const url = new URL(
        "/signup.html",
        getPreferredBaseUrl()
      );

      url.searchParams.set("ref", code);

      return url.href;
    }

    function getCurrentReferralLink() {
      return normalizeText(els.referralLink?.value);
    }

    function getReferralShareMessage() {
      const link = getCurrentReferralLink();

      if (!link) return "";

      const firstName = getFirstName(state.member || {});

      return [
        `Hey! ${firstName} invited you to join Card Leo Rewards.`,
        "Use my personal referral link below to create your account:",
        link,
        "Regular membership is $25 one-time enrollment plus $20 monthly. Complete secure checkout so your account can be activated and connected to my referral team."
      ].join("\n\n");
    }

    function setReferralShareStatus(message, type = "info") {
      if (!els.referralShareStatus) {
        return;
      }

      els.referralShareStatus.className = "referral-share-status";

      if (type === "success") {
        els.referralShareStatus.classList.add("success");
      }

      if (type === "error") {
        els.referralShareStatus.classList.add("error");
      }

      els.referralShareStatus.textContent =
        normalizeText(message);
    }

    async function writeClipboard(text) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }

      const temporary = document.createElement("textarea");

      temporary.value = text;
      temporary.setAttribute("readonly", "");
      temporary.style.position = "fixed";
      temporary.style.opacity = "0";
      temporary.style.pointerEvents = "none";

      document.body.appendChild(temporary);
      temporary.select();

      const copied = document.execCommand("copy");

      temporary.remove();

      return copied;
    }

    async function copyReferralLink() {
      const link = getCurrentReferralLink();

      if (!link) {
        setReferralShareStatus(
          "Referral link is not available yet.",
          "error"
        );

        return;
      }

      try {
        if (!await writeClipboard(link)) {
          throw new Error("Clipboard unavailable.");
        }

        setReferralShareStatus(
          "Referral link copied. Paste it into a text, email, or direct message.",
          "success"
        );
      } catch {
        setReferralShareStatus(
          "We could not copy the link automatically. Select the referral link and copy it manually.",
          "error"
        );
      }
    }

    async function copyReferralMessage() {
      const link = getCurrentReferralLink();

      if (!link) {
        setReferralShareStatus(
          "Referral link is not available yet.",
          "error"
        );

        return;
      }

      try {
        if (!await writeClipboard(getReferralShareMessage())) {
          throw new Error("Clipboard unavailable.");
        }

        setReferralShareStatus(
          "Referral message copied. Paste it into a text, email, Instagram DM, Facebook message, or anywhere else you recruit.",
          "success"
        );
      } catch {
        setReferralShareStatus(
          "We could not copy the referral message automatically.",
          "error"
        );
      }
    }

    function textReferralLink() {
      const link = getCurrentReferralLink();

      if (!link) {
        setReferralShareStatus(
          "Referral link is not available yet.",
          "error"
        );

        return;
      }

      const body = encodeURIComponent(
        getReferralShareMessage()
      );

      const isIOS = /iPad|iPhone|iPod/.test(
        navigator.userAgent
      );

      const smsUrl = isIOS
        ? `sms:&body=${body}`
        : `sms:?body=${body}`;

      setReferralShareStatus(
        "Opening your text messaging app...",
        "success"
      );

      window.location.href = smsUrl;
    }

    function emailReferralLink() {
      const link = getCurrentReferralLink();

      if (!link) {
        setReferralShareStatus(
          "Referral link is not available yet.",
          "error"
        );

        return;
      }

      const subject = encodeURIComponent(
        "Join Card Leo Rewards With My Referral Link"
      );

      const body = encodeURIComponent(
        getReferralShareMessage()
      );

      setReferralShareStatus(
        "Opening your email app...",
        "success"
      );

      window.location.href =
        `mailto:?subject=${subject}&body=${body}`;
    }

    async function shareReferralLink() {
      const link = getCurrentReferralLink();

      if (!link) {
        setReferralShareStatus(
          "Referral link is not available yet.",
          "error"
        );

        return;
      }

      if (navigator.share) {
        try {
          await navigator.share({
            title: "Card Leo Rewards",
            text: getReferralShareMessage(),
            url: link
          });

          setReferralShareStatus(
            "Referral link shared.",
            "success"
          );

          return;
        } catch (error) {
          if (error?.name === "AbortError") {
            return;
          }
        }
      }

      await copyReferralMessage();
    }

    function setTowerStatus(message, type = "info") {
      if (!els.towerStatus) {
        return;
      }

      if (!message) {
        els.towerStatus.hidden = true;
        els.towerStatus.className = "status-box";
        els.towerStatus.textContent = "";
        return;
      }

      els.towerStatus.hidden = false;
      els.towerStatus.className = "status-box";

      if (type === "success") {
        els.towerStatus.classList.add("success");
      }

      if (type === "error") {
        els.towerStatus.classList.add("error");
      }

      els.towerStatus.textContent = message;
    }

    function renderMember(member) {
      if (
        !member ||
        !state.sessionVerified ||
        (
          state.member &&
          member.id !== state.member.id
        )
      ) {
        return;
      }

      state.member = {
        ...(state.member || {}),
        ...member
      };

      if (els.memberName) {
        els.memberName.textContent = getFirstName(
          state.member
        );
      }

      if (els.memberTierBadge) {
        els.memberTierBadge.textContent =
          isPaidActive(state.member)
            ? state.entitlements.isLifetimeFounder
              ? "♛ Lifetime Founder"
              : `♛ ${getTier(state.member)}`
            : "Membership Review";
      }

      if (els.referralLink) {
        els.referralLink.value =
          isPaidActive(state.member) &&
          state.entitlements.canRecruit
            ? getReferralLink(state.member)
            : "";
      }

      renderMembership();

      renderBenefitsStatus({
        member: state.member,
        access: state.access || {}
      });
    }

    function getSummaryNumber(summary, keys, fallback = 0) {
      for (const key of keys) {
        const value = summary?.[key];

        if (
          value !== undefined &&
          value !== null &&
          value !== ""
        ) {
          const number = Number(value);

          return Number.isFinite(number)
            ? number
            : fallback;
        }
      }

      return fallback;
    }

    function normalizeSummary(payload = {}) {
      const summary =
        payload.summary ||
        payload.stats ||
        {};

      const count = keys =>
        getSummaryNumber(summary, keys, null);

      // Monetary values must be recorded ledger amounts, never signup counts.
      const recorded = summary.ledgerSource === "clr";

      const amount = keys =>
        recorded ? count(keys) : null;

      return {
        totalReferrals: count([
          "totalReferrals",
          "total_referrals"
        ]),

        approvedReferrals: count([
          "approvedReferrals",
          "approved_referrals"
        ]),

        directReferrals: count([
          "directReferrals",
          "direct_referrals"
        ]),

        teamReferrals: count([
          "teamReferrals",
          "team_referrals"
        ]),

        pendingReferrals: count([
          "pendingReferrals",
          "pending_referrals"
        ]),

        directEarnings: amount([
          "directEarnings",
          "direct_earnings"
        ]),

        teamEarnings: amount([
          "teamEarnings",
          "team_earnings"
        ]),

        totalEarned: amount([
          "totalEarned",
          "total_earned"
        ])
      };
    }

    function renderStats(summary = {}) {
      for (const key of [
        "totalReferrals",
        "approvedReferrals",
        "teamReferrals",
        "pendingReferrals"
      ]) {
        if (els[key]) {
          els[key].textContent =
            Number.isSafeInteger(summary[key]) &&
            summary[key] >= 0
              ? String(summary[key])
              : "—";
        }
      }

      setMoney(
        els.directEarnings,
        summary.directEarnings
      );

      setMoney(
        els.teamEarnings,
        summary.teamEarnings
      );

      setMoney(
        els.leaderboardTotal,
        summary.totalEarned
      );

      // Current balance and lifetime total are rendered only by /api/portal/rewards.
    }

    function markRewardsUnavailable(
      message = "Rewards could not be verified. Please refresh."
    ) {
      state.rewardsPayload = null;

      for (const key of [
        "currentBalance",
        "totalEarned",
        "heldRewards",
        "reservedRewards",
        "paidRewards",
        "recruitmentBonusEarned",
        "founderPoolAwarded",
        "founderPoolPending",
        "founderPoolPaid"
      ]) {
        setMoney(els[key], null);
      }

      if (els.rewardsStatus) {
        els.rewardsStatus.textContent = message;
      }
    }

    function renderRewardPayload(payload) {
      verifyOwnedPayload(payload, true);

      const summary = payload.summary;

      const keys = [
        "availableRewardsBalance",
        "totalRewardsEarned",
        "totalRewardsPaid",
        "heldRewardsBalance",
        "reservedRewardsBalance",
        "processingRewardsBalance",
        "totalRecruitmentBonusEarned",
        "founderPoolAwarded",
        "founderPoolPending",
        "founderPoolPaid"
      ];

      if (
        keys.some(key =>
          typeof summary[key] !== "number" ||
          !Number.isFinite(summary[key]) ||
          summary[key] < 0 ||
          !Number.isSafeInteger(
            Math.round(summary[key] * 100)
          ) ||
          Math.abs(
            summary[key] * 100 -
            Math.round(summary[key] * 100)
          ) > 0.000001
        )
      ) {
        throw new Error(
          "Rewards could not be verified."
        );
      }

      state.rewardsPayload = payload;

      setMoney(
        els.currentBalance,
        summary.availableRewardsBalance
      );

      setMoney(
        els.totalEarned,
        summary.totalRewardsEarned
      );

      setMoney(
        els.heldRewards,
        summary.heldRewardsBalance
      );

      setMoney(
        els.reservedRewards,
        Math.round(
          (
            summary.reservedRewardsBalance +
            summary.processingRewardsBalance
          ) * 100
        ) / 100
      );

      setMoney(
        els.paidRewards,
        summary.totalRewardsPaid
      );

      setMoney(
        els.recruitmentBonusEarned,
        summary.totalRecruitmentBonusEarned
      );

      setMoney(
        els.founderPoolAwarded,
        summary.founderPoolAwarded
      );

      setMoney(
        els.founderPoolPending,
        summary.founderPoolPending
      );

      setMoney(
        els.founderPoolPaid,
        summary.founderPoolPaid
      );

      if (els.rewardsStatus) {
        els.rewardsStatus.textContent =
          "Recorded rewards available for payout review. This is separate from your card balance.";
      }
    }

    function renderBonusProgress(bonus = {}) {
      if (!els.bonusProgress) return;

      const qualified =
        bonus.qualifyingPersonalRecruits;

      els.bonusProgress.textContent =
        bonus.qualificationPolicyReady === true &&
        Number.isSafeInteger(qualified) &&
        qualified >= 0
          ? `${qualified} qualifying personal recruits recorded. Next $100 milestone: ${(Math.floor(qualified / 10) + 1) * 10} qualifying personal recruits. Bonus earnings appear only after the award is recorded.`
          : "Bonus qualification is awaiting verification. Signup counts alone do not confirm a $100 bonus.";
    }

    function floorClass(floor) {
      const type = normalizeText(
        floor.type ||
        floor.level
      ).toLowerCase();

      const status = normalizeText(
        floor.status ||
        floor.state
      ).toLowerCase();

      if (type === "team") {
        return "tower-floor team";
      }

      if (type === "direct") {
        return "tower-floor direct";
      }

      if (status === "earned" || status === "approved") {
        return "tower-floor earned";
      }

      if (status === "pending") {
        return "tower-floor pending";
      }

      return "tower-floor locked";
    }

    function defaultFloors(summary = {}) {
      // Missing relationship data never manufactures earned floors.
      return Array.from(
        { length: 12 },
        (_, index) => ({
          floor: index + 1,
          label: "Awaiting referral data",
          status: "locked",
          type: "locked",
          amount: null
        })
      );
    }

    function renderFloors(payload = {}, summary = {}) {
      if (!els.towerFloors) {
        return;
      }

      const floors = Array.isArray(payload?.tower?.floors)
        ? payload.tower.floors
        : defaultFloors(summary);

      const sorted = [...floors].sort(
        (a, b) =>
          Number(b.floor || 0) -
          Number(a.floor || 0)
      );

      els.towerFloors.innerHTML = sorted.map(floor => {
        const amount =
          floor.earningsVerifiedForThisFloor === true &&
          typeof floor.amount === "number"
            ? floor.amount
            : null;

        const type = normalizeText(
          floor.type ||
          floor.level
        ).toLowerCase();

        const status = normalizeText(
          floor.status ||
          floor.state ||
          "locked"
        );

        let label =
          normalizeText(floor.label) ||
          normalizeText(floor.name);

        if (!label && type === "team") {
          label = "Second-level Referral";
        }

        if (!label && type === "direct") {
          label = "Direct Referral";
        }

        if (!label) {
          label = status === "pending"
            ? "Pending Referral"
            : "Open Floor";
        }

        const moneyText = amount !== null && amount > 0
          ? `+${money(amount)}`
          : [
              "approved",
              "earned",
              "active",
              "registered"
            ].includes(status.toLowerCase())
            ? "Registered"
            : titleCase(status || "Locked");

        return `
          <div class="${floorClass(floor)}">
            <span class="floor-number">
              ${escapeHtml(floor.floor || "")}
            </span>

            <span class="floor-name">
              ${escapeHtml(label)}
            </span>

            <span class="floor-money">
              ${escapeHtml(moneyText)}
            </span>
          </div>
        `;
      }).join("");
    }

    function getInitials(value) {
      const text = normalizeText(value);

      if (!text) {
        return "CL";
      }

      const clean = text.includes("@")
        ? text.split("@")[0]
        : text;

      const parts = clean.split(/\s+/).filter(Boolean);

      if (parts.length >= 2) {
        return (
          `${parts[0][0] || ""}` +
          `${parts[1][0] || ""}`
        ).toUpperCase();
      }

      return clean.slice(0, 2).toUpperCase();
    }

    function renderLeaderboard(payload = {}) {
      if (!els.leaderboardTable) {
        return;
      }

      const rows = Array.isArray(payload)
        ? payload
        : payload.leaderboard ||
          payload.rows ||
          payload.members ||
          payload.topEarners ||
          payload.top_earners ||
          [];

      const safeRows = Array.isArray(rows)
        ? rows.slice(0, 5)
        : [];

      const header = `
        <div class="table-row header">
          <span>Rank</span>
          <span>Member</span>
          <span>Qualified</span>
          <span>Earnings</span>
        </div>
      `;

      if (!safeRows.length) {
        els.leaderboardTable.innerHTML = header + `
          <div class="empty-box">
            No leaderboard activity yet.
          </div>
        `;

        if (payload.historicalLeaderboardBasis === "legacy_opening_balance_total") {
          els.leaderboardTable.innerHTML += historicalLeaderboardMarkup(payload);
        }
        return;
      }

      els.leaderboardTable.innerHTML = header + safeRows.map(
        (row, index) => {
          const rank = row.rank || index + 1;

          const name =
            row.name ||
            row.memberName ||
            row.member_name ||
            row.referralName ||
            row.full_name ||
            `Member #${rank}`;

          const email = "";

          const approved = Number(
            row.approvedReferrals ??
            row.approved_referrals ??
            row.approved ??
            0
          );

          const earned =
            typeof row.earnedAmount === "number"
              ? row.earnedAmount
              : null;

          return `
            <div class="table-row">
              <span>
                <span class="rank-medal">
                  ${escapeHtml(rank)}
                </span>
              </span>

              <span class="member-cell">
                <span class="avatar">
                  ${escapeHtml(getInitials(name || email))}
                </span>

                <span class="member-name">
                  ${escapeHtml(name)}

                  ${email ? `
                    <span class="member-email">
                      ${escapeHtml(email)}
                    </span>
                  ` : ""}
                </span>
              </span>

              <span>
                ${escapeHtml(approved)}
              </span>

              <span class="green-money">
                ${escapeHtml(money(earned))}
              </span>
            </div>
          `;
        }
      ).join("");

      if (payload.historicalLeaderboardBasis === "legacy_opening_balance_total") {
        els.leaderboardTable.innerHTML += historicalLeaderboardMarkup(payload);
      }
    }

    function renderRecentReferrals(payload = {}) {
      if (!els.recentReferralsTable) {
        return;
      }

      const rows = Array.isArray(payload)
        ? payload
        : payload.referrals ||
          payload.recentReferrals ||
          payload.recent_referrals ||
          [];

      const safeRows = Array.isArray(rows)
        ? rows.slice(0, 5)
        : [];

      const header = `
        <div class="table-row header">
          <span>Type</span>
          <span>Member</span>
          <span>Status</span>
          <span>Recorded Reward</span>
        </div>
      `;

      if (!safeRows.length) {
        els.recentReferralsTable.innerHTML = header + `
          <div class="empty-box">
            No recent referrals yet.
          </div>
        `;

        return;
      }

      els.recentReferralsTable.innerHTML = header + safeRows.map(
        referral => {
          const type = normalizeText(
            referral.level ||
            referral.type ||
            "direct"
          ).toLowerCase();

          const isTeam = type === "team";
          const label = isTeam ? "Team" : "Direct";

          const name =
            referral.name ||
            referral.full_name ||
            referral.fullName ||
            referral.email ||
            "New Member";

          const email = normalizeEmail(referral.email);

          const statusRaw = normalizeText(
            referral.statusLabel ||
            referral.status,
            "Pending"
          );

          const normalizedStatus = statusRaw.toLowerCase();

          const approved = [
            "approved",
            "active",
            "paid",
            "current",
            "completed",
            "complete"
          ].some(
            status => normalizedStatus.includes(status)
          );

          const status = approved
            ? "approved"
            : "pending";

          const joined = formatDate(
            referral.created_at ||
            referral.createdAt ||
            referral.joined_at ||
            referral.joinedAt
          );

          const amount =
            referral.rewardAmountAvailable === true &&
            typeof referral.amount === "number"
              ? referral.amount
              : null;

          return `
            <div class="table-row">
              <span>
                ${escapeHtml(label)}
              </span>

              <span class="member-cell">
                <span class="avatar">
                  ${escapeHtml(getInitials(name || email))}
                </span>

                <span class="member-name">
                  ${escapeHtml(name)}

                  ${email ? `
                    <span class="member-email">
                      ${escapeHtml(email)}
                    </span>
                  ` : ""}

                  ${joined !== "—" ? `
                    <span class="member-email">
                      Joined ${escapeHtml(joined)}
                    </span>
                  ` : ""}
                </span>
              </span>

              <span>
                <span class="status-tag ${status}">
                  ${escapeHtml(titleCase(statusRaw))}
                </span>
              </span>

              <span class="${
                isTeam
                  ? "blue-money"
                  : approved
                    ? "green-money"
                    : ""
              }">
                ${
                  amount !== null
                    ? escapeHtml(money(amount))
                    : "Not itemized"
                }
              </span>
            </div>
          `;
        }
      ).join("");
    }

    function renderReferralPayload(payload = {}) {
      verifyOwnedPayload(payload);

      if (payload.summary?.ledgerSource !== "clr") {
        throw new Error(
          "Referral totals could not be verified."
        );
      }

      state.referralsPayload = payload;
      state.referralPayload = payload;

      renderStats(normalizeSummary(payload));
      renderFloors(payload, normalizeSummary(payload));
      renderRecentReferrals(payload);
      renderBonusProgress(payload.recruitmentBonus);

      const code = getReferralCode(payload.member);

      if (els.referralLink) {
        els.referralLink.value = code
          ? getReferralLink({ referral_code: code })
          : "";
      }

      renderMembership();

      setTowerStatus(
        "Recorded referral totals loaded. Active status alone does not confirm a reward or payout.",
        "success"
      );
    }

    async function loadSession() {
      if (state.sessionPromise) {
        return state.sessionPromise;
      }

      state.sessionPromise = (async () => {
        const data = await fetchJson(API.me);

        const member =
          data.member ||
          data.profile ||
          data.user;

        if (!member?.id) {
          if (data.authenticated === false) {
            await redirectToLoginOnlyIfActuallyLoggedOut(
              "missing session"
            );
          }

          throw new Error(
            "Membership identity could not be verified."
          );
        }

        const e = verifiedEntitlements(data);

        // Payment-required regular accounts can be returned authenticated:false.
        // Their identity is still owned by the saved session; do not start a login loop.
        if (
          data.authenticated !== true &&
          data.requiresPayment !== true &&
          data.requires_payment !== true &&
          e.membershipType !== "founder"
        ) {
          await redirectToLoginOnlyIfActuallyLoggedOut(
            "session unverified"
          );

          return null;
        }

        state.entitlements = e;
        state.member = member;
        state.sessionVerified = true;
        state.access = getAccessData(data);

        renderMember(member);
        renderBenefitsStatus(data);

        if (!isPaidActive(member)) {
          markRewardsUnavailable(
            "Membership review is required. Your team remains saved."
          );

          setTowerStatus(
            "Referral access is unavailable while your membership needs review. Your team remains saved.",
            "error"
          );

          return null;
        }

        return member;
      })();

      try {
        return await state.sessionPromise;
      } finally {
        state.sessionPromise = null;
      }
    }

    async function loadOverview() {
      try {
        const data = verifyOwnedPayload(
          await fetchJson(API.overview)
        );

        const member =
          data.member ||
          data.profile ||
          data.user;

        state.overview = data;

        renderMember({
          ...state.member,
          ...member
        });

        renderBenefitsStatus({
          ...data,
          member: state.member
        });

        // Overview may contain historical totals.
        // Never use those as current rewards.
      } catch {
        // A missing optional overview does not log out the member or replace money.
      }
    }

    async function loadReferralDashboard() {
      setTowerStatus("Loading verified referral data…");

      const [
        referralsResult,
        leaderboardResult,
        rewardsResult
      ] = await Promise.allSettled([
        fetchJson(API.referrals),
        fetchJson(API.leaderboard),
        fetchJson(API.rewards)
      ]);

      try {
        if (referralsResult.status !== "fulfilled") {
          throw referralsResult.reason;
        }

        renderReferralPayload(referralsResult.value);
      } catch {
        state.referralsPayload = null;
        state.referralPayload = null;

        renderStats({});
        renderFloors({});

        if (els.recentReferralsTable) {
          els.recentReferralsTable.textContent =
            "Referral data is temporarily unavailable. Please refresh.";
        }

        renderBonusProgress();

        setTowerStatus(
          "Referral data could not be verified. Your saved team has not been changed.",
          "error"
        );
      }

      try {
        if (leaderboardResult.status !== "fulfilled") {
          throw leaderboardResult.reason;
        }

        const payload = verifyOwnedPayload(
          leaderboardResult.value
        );

        if (
          payload.leaderboardBasis !==
          "recorded_direct_referral_awards"
        ) {
          throw new Error(
            "Unverified leaderboard."
          );
        }

        state.leaderboardPayload = payload;

        renderLeaderboard(payload);
      } catch {
        state.leaderboardPayload = null;

        if (els.leaderboardTable) {
          els.leaderboardTable.textContent =
            "Leaderboard data is temporarily unavailable. Please refresh.";
        }
      }

      try {
        if (rewardsResult.status !== "fulfilled") {
          throw rewardsResult.reason;
        }

        renderRewardPayload(rewardsResult.value);
      } catch {
        markRewardsUnavailable();
      }
    }

    function renderMemberCardPreview(payload = {}) {
      state.memberCardPayload = payload;

      const member = payload.member || {};

      if (member.id !== state.member?.id) {
        throw new Error(
          "Card information could not be verified."
        );
      }

      const card = payload.card || {};

      const balance =
        payload.balance ||
        payload.allowance ||
        {};

      const readiness = payload.readiness || {};
      const lithic = payload.lithic || {};

      const fullName = getFullName(member);

      if (els.myCardHolderName) {
        els.myCardHolderName.textContent =
          fullName.toUpperCase();
      }

      const rawLastFour = normalizeText(
        card.lastFour ||
        card.last_four
      );

      const lastFour = /^\d{4}$/.test(rawLastFour)
        ? rawLastFour
        : "";

      const masked = lastFour
        ? `•••• •••• •••• ${lastFour}`
        : "•••• •••• •••• ••••";

      if (els.myCardMaskedNumber) {
        els.myCardMaskedNumber.textContent = masked;
      }

      const rawStatus = normalizeText(
        card.cardStatus ||
        card.card_status ||
        readiness.stage ||
        "preparing"
      );

      const normalizedStatus = rawStatus.toLowerCase();

      const cardIsActive =
        [
          "open",
          "active",
          "card_created"
        ].includes(normalizedStatus) ||
        readiness.cardCreated === true;

      if (els.myCardStatusPill) {
        els.myCardStatusPill.className =
          "my-card-status-pill";

        if (cardIsActive) {
          els.myCardStatusPill.classList.add("active");
          els.myCardStatusPill.textContent = "Active";
        } else {
          els.myCardStatusPill.textContent =
            readiness.stage === "ready_for_card"
              ? "Ready"
              : titleCase(rawStatus || "Preparing");
        }
      }

      const currency = normalizeText(
        balance.currency,
        "USD"
      );

      const liveBalance =
        balance.live === true &&
        [
          "lithic_card",
          "lithic_account"
        ].includes(balance.source);

      const available =
        liveBalance &&
        currency.toUpperCase() === "USD" &&
        typeof balance.available === "number" &&
        balance.available >= 0
          ? balance.available
          : null;

      const pending =
        liveBalance &&
        currency.toUpperCase() === "USD" &&
        typeof balance.pending === "number" &&
        balance.pending >= 0
          ? balance.pending
          : null;

      setMoney(
        els.myCardAvailableBalance,
        available
      );

      if (els.myCardPendingBalance) {
        els.myCardPendingBalance.textContent =
          `Pending: ${money(pending)}`;
      }

      const cardType = normalizeText(
        card.cardType ||
        card.card_type
      );

      if (els.myCardTypeMeta) {
        els.myCardTypeMeta.textContent = cardType
          ? `Card: ${titleCase(cardType)}`
          : readiness.cardCreated
            ? "Card: Virtual"
            : "Card: Preparing";
      }

      if (els.myCardProviderMeta) {
        els.myCardProviderMeta.textContent = lithic.enabled
          ? "Provider: Lithic"
          : "Provider: Preparing";
      }

      if (els.myCardPreviewMessage) {
        els.myCardPreviewMessage.textContent =
          readiness.message ||
          (
            readiness.cardCreated
              ? "Your Card Leo digital allowance card is ready. Open My Card to view your live allowance and recent activity."
              : "Your Card Leo digital allowance card will connect approved allowance rewards to one private member card dashboard."
          );
      }

      if (els.myCardPreviewNote) {
        if (readiness.cardCreated) {
          els.myCardPreviewNote.textContent = liveBalance
            ? "Open My Card for your masked card details, verified card balance, and recent activity."
            : "A live card balance could not be verified. Available rewards are shown separately and are not automatically loaded onto your card.";
        } else if (!lithic.enabled) {
          els.myCardPreviewNote.textContent =
            "Your card is not ready yet. You can continue to review your rewards and membership benefits.";
        } else {
          els.myCardPreviewNote.textContent =
            "Open My Card to review your current setup stage and continue when your account becomes eligible.";
        }
      }
    }

    async function loadMemberCardPreview() {
      try {
        renderMemberCardPreview(
          await fetchJson(API.memberCard)
        );
      } catch {
        state.memberCardPayload = null;

        setMoney(
          els.myCardAvailableBalance,
          null
        );

        if (els.myCardPendingBalance) {
          els.myCardPendingBalance.textContent =
            "Pending: Unavailable";
        }

        if (els.myCardStatusPill) {
          els.myCardStatusPill.textContent =
            "Unavailable";
        }

        if (els.myCardPreviewMessage) {
          els.myCardPreviewMessage.textContent =
            "Card information could not be verified. Open My Card or refresh to try again.";
        }

        if (els.myCardPreviewNote) {
          els.myCardPreviewNote.textContent =
            "Your rewards balance is shown separately. A card data error does not change your saved rewards.";
        }
      }
    }

    async function openBillingPortal() {
      // The billing page selects the correct regular or lifetime membership flow.
      // Opening the dashboard never creates a charge or checkout session.
      window.location.href = "/portal/billing.html";
    }

    async function logout() {
      if (!els.logoutButton) return;

      const oldText = els.logoutButton.textContent;

      els.logoutButton.disabled = true;
      els.logoutButton.textContent = "Logging out…";

      try {
        await fetchJson(API.logout, {
          method: "POST"
        });

        state.sessionVerified = false;
        state.member = null;
        state.entitlements = null;

        window.location.replace("/login.html");
      } catch {
        els.logoutButton.disabled = false;
        els.logoutButton.textContent = oldText;

        setTowerStatus(
          "We could not confirm sign out. Please try again.",
          "error"
        );
      }
    }

    async function refreshDashboard() {
      if (
        state.refreshPromise ||
        state.isRedirecting
      ) {
        return state.refreshPromise;
      }

      state.refreshPromise = (async () => {
        if (els.refreshDashboardButton) {
          els.refreshDashboardButton.disabled = true;
        }

        state.sessionVerified = false;

        markRewardsUnavailable(
          "Refreshing verified rewards…"
        );

        renderStats({});
        renderFloors({});

        if (els.recentReferralsTable) {
          els.recentReferralsTable.textContent =
            "Checking saved referrals…";
        }

        if (els.leaderboardTable) {
          els.leaderboardTable.textContent =
            "Checking leaderboard…";
        }

        setMoney(
          els.myCardAvailableBalance,
          null
        );

        if (els.myCardPendingBalance) {
          els.myCardPendingBalance.textContent =
            "Pending: Checking…";
        }

        if (els.referralLink) {
          els.referralLink.value = "";
        }

        renderMembership();

        renderBenefitsStatus({
          member: state.member,
          access: state.access || {}
        });

        try {
          const member = await loadSession();

          if (!member) return;

          state.hasLoaded = true;

          await Promise.allSettled([
            loadOverview(),
            loadReferralDashboard(),
            loadMemberCardPreview()
          ]);
        } catch (error) {
          if (error.status === 401) {
            await redirectToLoginOnlyIfActuallyLoggedOut(
              "session expired"
            );
          } else {
            setTowerStatus(
              "Membership verification is temporarily unavailable. Please refresh; your saved account has not been changed.",
              "error"
            );

            if (els.membershipDetails) {
              els.membershipDetails.textContent =
                "Membership could not be verified. Please refresh or contact support.";
            }

            if (els.memberTierBadge) {
              els.memberTierBadge.textContent =
                "Membership verification unavailable";
            }

            if (els.benefitsStatus) {
              els.benefitsStatus.textContent =
                "Benefits access could not be verified right now.";
            }
          }
        } finally {
          if (els.refreshDashboardButton) {
            els.refreshDashboardButton.disabled = false;
          }
        }
      })();

      try {
        return await state.refreshPromise;
      } finally {
        state.refreshPromise = null;
      }
    }

    function bindEvents() {
      if (state.eventsBound) return;

      state.eventsBound = true;

      els.copyReferralButton?.addEventListener(
        "click",
        copyReferralLink
      );

      els.copyReferralTextButton?.addEventListener(
        "click",
        copyReferralMessage
      );

      els.textReferralButton?.addEventListener(
        "click",
        textReferralLink
      );

      els.emailReferralButton?.addEventListener(
        "click",
        emailReferralLink
      );

      els.shareReferralButton?.addEventListener(
        "click",
        shareReferralLink
      );

      els.promoShareButton?.addEventListener(
        "click",
        shareReferralLink
      );

      els.billingPortalButton?.addEventListener(
        "click",
        openBillingPortal
      );

      els.logoutButton?.addEventListener(
        "click",
        logout
      );

      els.refreshDashboardButton?.addEventListener(
        "click",
        refreshDashboard
      );

      window.addEventListener(
        "cardleo:auth-ready",
        () => {
          if (
            !state.hasLoaded &&
            !state.refreshPromise
          ) {
            refreshDashboard();
          }
        }
      );

      window.addEventListener(
        "cardleo:auth-failed",
        () => {
          if (!state.refreshPromise) {
            refreshDashboard();
          }
        }
      );

      window.addEventListener(
        "pageshow",
        event => {
          if (event.persisted) {
            refreshDashboard();
          }
        }
      );
    }

    async function init() {
      bindEvents();
      renderStats({});
      renderMembership();
      renderBenefitsStatus({});

      return refreshDashboard();
    }

    window.CardLeoDashboard = Object.freeze({
      version: "85",
      mode: "external",
      refresh: refreshDashboard
    });

    init();
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      bootDashboard,
      { once: true }
    );
  } else {
    bootDashboard();
  }
})();