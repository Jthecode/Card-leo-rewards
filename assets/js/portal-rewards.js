// assets/js/portal-rewards.js
// File 88 — verified rewards and historical opening balance.

(function bootRewards() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootRewards, { once: true });
    return;
  }

  if (window.CardLeoPortalRewards?.version === "88") return;

  // File 35 already owns its rewards UI. Do not attach a second controller.
  if (
    document.body.dataset.rewardsPageVersion === "35" &&
    document.body.dataset.rewardsController !== "external"
  ) {
    window.CardLeoPortalRewards = Object.freeze({
      version: "88",
      mode: "inline-35",
    });
    return;
  }

  const CONFIG = {
    meEndpoint: "/api/auth/me",
    rewardsEndpoint: "/api/portal/rewards",
    billingPortalEndpoint: "/api/billing/portal",
    logoutEndpoint: "/api/auth/logout",
    loginPage: "/login.html",
    unauthorizedPage: "/unauthorized.html",

    activationFee: 25,
    monthlyFee: 20,
    billingDay: 10,
    referralRewardAmount: 7,
    payoutWindow:
      "Founder pool every three months; payouts require verification",

    authGuardOptions: {
      meEndpoint: "/api/auth/me",
      logoutEndpoint: "/api/auth/logout",
      loginPage: "/login.html",
      unauthorizedPage: "/unauthorized.html",
      redirectOnFail: false,
      requirePortalAccess: false,
      showLoader: false,
      autoBindLogout: false,
      debug: false,
    },
  };

  const ACTIVE_STATUSES = new Set([
    "active",
    "approved",
    "auto_approved",
    "paid",
    "current",
    "succeeded",
  ]);

  const PENDING_STATUSES = new Set([
    "pending",
    "payment_pending",
    "pending_payment",
    "checkout_created",
    "unpaid",
    "processing",
  ]);

  const BAD_STATUSES = new Set([
    "denied",
    "declined",
    "cancelled",
    "canceled",
    "failed",
    "suspended",
    "past_due",
  ]);

  const state = {
    member: null,
    profile: null,
    rewards: [],
    payouts: [],
    payments: [],
    cycles: [],
    summary: null,
    rewardAccount: null,
    support: null,
    notices: [],
    raw: null,
    isLoading: false,
    authReady: false,
    entitlements: null,
    sessionVerified: false,
    referralSummary: null,
    recruitmentBonus: null,
  };

  let loadingPromise = null;
  let initialized = false;
  let refreshBound = false;

  const verifiedPayloads = new WeakSet();

  const awardStatuses = new Set([
    "held",
    "available",
    "reserved",
    "processing",
    "paid",
    "reversed",
  ]);

  const entitlementFields = [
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

  function recordedAmount(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      !Number.isSafeInteger(Math.round(value * 100)) ||
      Math.abs(value * 100 - Math.round(value * 100)) > 0.000001
    ) {
      throw new Error("Reward amount could not be verified.");
    }

    return value;
  }

  function readEntitlements(data) {
    const e = data?.entitlements || data?.member?.entitlements;

    if (
      !e ||
      !["regular", "founder"].includes(e.membershipType) ||
      [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "canRecruit",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some((key) => typeof e[key] !== "boolean")
    ) {
      throw new Error("Membership verification is unavailable.");
    }

    if (
      e.membershipActive &&
      e.membershipType === "founder" &&
      (
        !e.isLifetimeFounder ||
        e.requiresMonthlyPayment ||
        !/^[A-Z]{2}$/.test(e.founderState || "") ||
        !Number.isInteger(e.founderSeatNumber) ||
        e.founderSeatNumber < 1 ||
        e.founderSeatNumber > 100
      )
    ) {
      throw new Error("Founder membership could not be verified.");
    }

    if (
      e.membershipType === "regular" &&
      (e.isLifetimeFounder || !e.requiresMonthlyPayment)
    ) {
      throw new Error("Membership verification is unavailable.");
    }

    return { ...e };
  }

  function verifyOwner(data, financial = false) {
    const e = readEntitlements(data);
    const member = data.member || data.profile || data.user;

    if (
      !state.sessionVerified ||
      member?.id !== state.member?.id ||
      entitlementFields.some(
        (key) => e[key] !== state.entitlements[key]
      ) ||
      (
        financial &&
        (
          data.ledgerSource !== "clr" ||
          data.summary?.ledgerSource !== "clr"
        )
      )
    ) {
      throw new Error("Rewards could not be verified.");
    }

    return data;
  }

  function requireResult(result) {
    if (
      !result.response.ok ||
      result.payload?.ok === false ||
      result.payload?.success === false ||
      !isObject(result.payload)
    ) {
      const error = new Error(
        "The requested information could not be verified."
      );

      error.status = result.response.status;
      throw error;
    }

    return result.data;
  }

  function safeRewardLink(value) {
    if (!value || value === "#") return "#";

    try {
      const url = new URL(value, window.location.href);
      const origin = new URL(window.location.href).origin;

      return (
        url.origin === origin &&
        !url.username &&
        !url.password &&
        [
          "/portal/rewards.html",
          "/portal/referrals.html",
          "/portal/benefits.html",
          "/portal/billing.html",
        ].includes(url.pathname)
      )
        ? url.pathname
        : "#";
    } catch {
      return "#";
    }
  }

  function normalizeText(value, fallback = "") {
    const text = String(value ?? "").trim();
    return text || fallback;
  }

  function normalizeEmail(value) {
    return normalizeText(value).toLowerCase();
  }

  function isObject(value) {
    return (
      Boolean(value) &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function unwrapApiPayload(payload) {
    if (!isObject(payload)) return {};
    return isObject(payload.data) ? payload.data : payload;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function titleCase(value) {
    return String(value || "")
      .replace(/[_-]+/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map(
        (part) =>
          part.charAt(0).toUpperCase() +
          part.slice(1).toLowerCase()
      )
      .join(" ");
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

  function formatNumber(value) {
    return Number.isSafeInteger(value) && value >= 0
      ? value.toLocaleString("en-US")
      : "—";
  }

  function formatPoints() {
    return "Not applicable — rewards are USD";
  }

  function formatDate(value, fallback = "—") {
    if (!value) return fallback;

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return String(value);

    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(date);
  }

  function formatDateTime(value) {
    if (!value) return "—";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "—";

    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }

  async function fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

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
          ...(options.headers || {}),
        },
      });

      const payload = await response.json().catch(() => null);

      return {
        response,
        payload,
        data: unwrapApiPayload(payload),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function redirectToLogin() {
    const next =
      `${window.location.pathname}${window.location.search || ""}`;

    window.location.href =
      `${CONFIG.loginPage}?next=${encodeURIComponent(next)}`;
  }

  function redirectToUnauthorized() {
    const next =
      `${window.location.pathname}${window.location.search || ""}`;

    window.location.href =
      `${CONFIG.unauthorizedPage}?next=${encodeURIComponent(next)}`;
  }

  function setText(selector, value) {
    if (!selector) return;

    document.querySelectorAll(selector).forEach((node) => {
      node.textContent = normalizeText(value);
    });
  }

  function setHtml(selector, value) {
    if (!selector) return;

    document.querySelectorAll(selector).forEach((node) => {
      node.innerHTML = String(value ?? "");
    });
  }

  function setHidden(selector, hidden) {
    if (!selector) return;

    document.querySelectorAll(selector).forEach((node) => {
      node.hidden = Boolean(hidden);
    });
  }

  function getStatusNode() {
    return (
      document.querySelector("[data-rewards-page-status]") ||
      document.querySelector("#rewards-page-status") ||
      document.querySelector("[data-rewards-status]") ||
      document.querySelector("#rewards-status") ||
      document.querySelector("#statusBanner")
    );
  }

  function setStatus(target, type, message) {
    const el =
      typeof target === "string"
        ? document.querySelector(target)
        : target;

    if (!el) return;

    el.hidden = false;
    el.textContent = normalizeText(message);
    el.dataset.state = type || "info";

    el.style.display = "block";
    el.style.padding = "14px 16px";
    el.style.borderRadius = "16px";
    el.style.marginTop = "12px";
    el.style.fontSize = "0.95rem";
    el.style.lineHeight = "1.5";
    el.style.border = "1px solid rgba(255,255,255,0.08)";

    if (type === "success") {
      el.style.background = "rgba(34, 197, 94, 0.10)";
      el.style.color = "#d9ffe8";
      el.style.borderColor = "rgba(34, 197, 94, 0.28)";
    } else if (type === "error") {
      el.style.background = "rgba(239, 68, 68, 0.10)";
      el.style.color = "#ffe2e2";
      el.style.borderColor = "rgba(239, 68, 68, 0.28)";
    } else if (type === "warning") {
      el.style.background = "rgba(255, 209, 102, 0.10)";
      el.style.color = "#ffeaa6";
      el.style.borderColor = "rgba(255, 209, 102, 0.28)";
    } else {
      el.style.background = "rgba(216, 176, 94, 0.10)";
      el.style.color = "#f4ead3";
      el.style.borderColor = "rgba(216, 176, 94, 0.25)";
    }
  }

  function clearStatus(target) {
    const el =
      typeof target === "string"
        ? document.querySelector(target)
        : target;

    if (!el) return;

    el.hidden = true;
    el.textContent = "";
    el.dataset.state = "";
  }

  function getFullName(member = {}, profile = {}) {
    const fullName =
      normalizeText(member.fullName) ||
      normalizeText(member.full_name) ||
      normalizeText(member.name) ||
      normalizeText(profile.fullName) ||
      normalizeText(profile.full_name) ||
      normalizeText(profile.name);

    if (fullName) return fullName;

    const firstName =
      normalizeText(member.firstName || member.first_name) ||
      normalizeText(profile.firstName || profile.first_name);

    const lastName =
      normalizeText(member.lastName || member.last_name) ||
      normalizeText(profile.lastName || profile.last_name);

    return (
      [firstName, lastName].filter(Boolean).join(" ") ||
      "Card Leo Member"
    );
  }

  function getFirstName(member = {}, profile = {}) {
    const firstName =
      normalizeText(member.firstName || member.first_name) ||
      normalizeText(profile.firstName || profile.first_name);

    if (firstName) return firstName;

    return getFullName(member, profile).split(/\s+/)[0] || "Member";
  }

  function getMemberStatus(member = {}, profile = {}) {
    return normalizeText(
      member.membership_status ||
        member.membershipStatus ||
        member.memberStatus ||
        member.member_status ||
        member.status ||
        profile.membership_status ||
        profile.membershipStatus ||
        profile.memberStatus ||
        profile.member_status ||
        profile.status ||
        "payment_pending"
    ).toLowerCase();
  }

  function getPaymentStatus(member = {}, profile = {}) {
    return normalizeText(
      member.payment_status ||
        member.paymentStatus ||
        profile.payment_status ||
        profile.paymentStatus ||
        ""
    ).toLowerCase();
  }

  function getApprovalStatus(member = {}, profile = {}) {
    return normalizeText(
      member.approval_status ||
        member.approvalStatus ||
        profile.approval_status ||
        profile.approvalStatus ||
        ""
    ).toLowerCase();
  }

  function getTier(member = {}, profile = {}) {
    if (state.entitlements?.membershipType === "founder") {
      return "Lifetime Founder";
    }

    return normalizeText(
      member.tier_name ||
        member.tierName ||
        member.membership_tier ||
        member.membershipTier ||
        member.tier ||
        member.accessLevel ||
        member.access_level ||
        profile.tier_name ||
        profile.tierName ||
        profile.membership_tier ||
        profile.membershipTier ||
        profile.tier ||
        "VIP Member"
    );
  }

  function getStatusLabel(status) {
    const value = normalizeText(status).toLowerCase();

    if (value === "auto_approved") return "Auto Approved";
    if (value === "payment_pending") return "Payment Pending";
    if (value === "pending_payment") return "Payment Pending";
    if (value === "checkout_created") return "Checkout Created";
    if (value === "past_due") return "Past Due";

    return titleCase(value || "Payment Pending");
  }

  function isPaidActive(member = {}) {
    return (
      state.sessionVerified &&
      member.id === state.member?.id &&
      state.entitlements?.membershipActive === true &&
      state.entitlements?.canAccessPortal === true
    );
  }

  function isPendingPayment(member = {}) {
    return (
      state.sessionVerified &&
      member.id === state.member?.id &&
      state.entitlements?.requiresMonthlyPayment === true &&
      !isPaidActive(member)
    );
  }

  function isBadStatus(member = {}) {
    return (
      state.sessionVerified &&
      member.id === state.member?.id &&
      (
        !state.entitlements?.canAccessPortal ||
        (
          state.entitlements?.membershipType === "founder" &&
          !state.entitlements?.membershipActive
        )
      )
    );
  }

  function getPortalAccess(member = {}) {
    return (
      state.sessionVerified &&
      member.id === state.member?.id &&
      state.entitlements?.canAccessPortal === true
    );
  }

  function getNextBillingDate(member = {}) {
    return (
      member.next_billing_date ||
      member.nextBillingDate ||
      member.current_period_end ||
      member.currentPeriodEnd ||
      ""
    );
  }

  function normalizeMember(member = {}, profile = {}) {
    const safeMember = isObject(member) ? member : {};
    const safeProfile = isObject(profile) ? profile : {};

    const fullName = getFullName(safeMember, safeProfile);
    const firstName = getFirstName(safeMember, safeProfile);
    const status = getMemberStatus(safeMember, safeProfile);
    const paymentStatus = getPaymentStatus(safeMember, safeProfile);

    const approvalStatus =
      getApprovalStatus(safeMember, safeProfile) ||
      (
        isPaidActive(safeMember, safeProfile)
          ? "auto_approved"
          : "payment_pending"
      );

    const tier = getTier(safeMember, safeProfile);

    return {
      ...safeMember,

      id:
        safeMember.id ||
        safeMember.signupId ||
        safeMember.signup_id ||
        safeProfile.id ||
        "",

      signupId:
        safeMember.signupId ||
        safeMember.signup_id ||
        safeMember.id ||
        safeProfile.signupId ||
        safeProfile.signup_id ||
        safeProfile.id ||
        "",

      portalUserId:
        safeMember.portalUserId ||
        safeMember.portal_user_id ||
        "",

      firstName,
      first_name: firstName,

      lastName:
        safeMember.lastName ||
        safeMember.last_name ||
        safeProfile.lastName ||
        safeProfile.last_name ||
        "",

      fullName,
      full_name: fullName,
      name: fullName,

      email: normalizeEmail(
        safeMember.email || safeProfile.email
      ),

      phone: safeMember.phone || safeProfile.phone || "",
      city: safeMember.city || safeProfile.city || "",

      state:
        state.entitlements?.membershipType === "founder"
          ? state.entitlements.founderState || ""
          : safeMember.state || safeProfile.state || "",

      status,
      memberStatus: status,
      member_status: status,
      membershipStatus: status,
      membership_status: status,

      paymentStatus,
      payment_status: paymentStatus,

      approvalStatus,
      approval_status: approvalStatus,

      tier,
      tierLabel: titleCase(tier),

      portalAccess: getPortalAccess(
        {
          ...safeMember,
          status,
          payment_status: paymentStatus,
          approval_status: approvalStatus,
        },
        safeProfile
      ),

      accessLevel:
        safeMember.accessLevel ||
        safeMember.access_level ||
        tier ||
        "member",

      joinedAt:
        safeMember.joinedAt ||
        safeMember.joined_at ||
        safeMember.createdAt ||
        safeMember.created_at ||
        null,

      createdAt:
        safeMember.createdAt ||
        safeMember.created_at ||
        null,

      updatedAt:
        safeMember.updatedAt ||
        safeMember.updated_at ||
        null,

      stripeCustomerId:
        safeMember.stripeCustomerId ||
        safeMember.stripe_customer_id ||
        "",

      stripe_customer_id:
        safeMember.stripeCustomerId ||
        safeMember.stripe_customer_id ||
        "",

      stripeSubscriptionId:
        safeMember.stripeSubscriptionId ||
        safeMember.stripe_subscription_id ||
        "",

      stripe_subscription_id:
        safeMember.stripeSubscriptionId ||
        safeMember.stripe_subscription_id ||
        "",

      nextBillingDate:
        state.entitlements?.membershipType === "founder"
          ? ""
          : getNextBillingDate(safeMember),

      next_billing_date:
        state.entitlements?.membershipType === "founder"
          ? ""
          : getNextBillingDate(safeMember),

      activationFeeAmount:
        state.entitlements?.membershipType === "founder"
          ? 0
          : CONFIG.activationFee,

      monthlyFeeAmount:
        state.entitlements?.membershipType === "founder"
          ? 0
          : CONFIG.monthlyFee,

      billingDay:
        state.entitlements?.membershipType === "founder"
          ? null
          : CONFIG.billingDay,
    };
  }

  function normalizeStatusTone(status) {
    const value = normalizeText(status).toLowerCase();

    if (
      [
        "active",
        "available",
        "earned",
        "approved",
        "unlocked",
        "posted",
        "paid",
        "released",
        "success",
        "auto_approved",
      ].includes(value)
    ) {
      return "success";
    }

    if (
      [
        "pending",
        "processing",
        "in review",
        "scheduled",
        "reward_pending",
        "open",
        "payment_pending",
        "pending_payment",
        "checkout_created",
      ].includes(value)
    ) {
      return "warning";
    }

    if (
      [
        "expired",
        "inactive",
        "redeemed",
        "used",
        "ended",
        "voided",
        "cancelled",
        "canceled",
        "denied",
        "failed",
        "suspended",
      ].includes(value)
    ) {
      return "danger";
    }

    return "primary";
  }

  function badgeStyles(tone) {
    if (tone === "success") {
      return {
        background: "rgba(34,197,94,0.12)",
        color: "#d8ffe6",
        border: "1px solid rgba(34,197,94,0.25)",
      };
    }

    if (tone === "warning") {
      return {
        background: "rgba(255,209,102,0.12)",
        color: "#ffeaa6",
        border: "1px solid rgba(255,209,102,0.24)",
      };
    }

    if (tone === "danger") {
      return {
        background: "rgba(239,68,68,0.12)",
        color: "#ffd2d8",
        border: "1px solid rgba(239,68,68,0.24)",
      };
    }

    return {
      background: "rgba(255,255,255,0.06)",
      color: "#f8f3e8",
      border: "1px solid rgba(255,255,255,0.10)",
    };
  }

  function renderHistoricalOpeningBalance(data, memberId) {
    const target = document.getElementById("recordedOpeningBalance");
    if (!target) return;

    target.hidden = true;
    target.textContent = "";

    const opening = data?.summary?.historicalOpeningBalance;
    if (
      !memberId ||
      data?.member?.id !== memberId ||
      data.summary?.ledgerSource !== "clr" ||
      opening?.status !== "recorded" ||
      opening.memberId !== memberId ||
      opening.currency !== "USD" ||
      opening.historicalOnly !== true ||
      opening.mergedIntoCurrentLedger !== false ||
      opening.payoutEligible !== null ||
      opening.payableCents !== null ||
      !["pending_review", "reconciled"].includes(opening.reconciliationStatus) ||
      ![opening.directCents, opening.teamCents, opening.totalCents].every(
        amount => Number.isSafeInteger(amount) && amount >= 0
      ) ||
      !Number.isSafeInteger(opening.directCents + opening.teamCents) ||
      opening.directCents + opening.teamCents !== opening.totalCents
    ) return;

    const format = cents => new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(cents / 100);

    const status = opening.reconciliationStatus === "pending_review"
      ? "Pending reconciliation"
      : "Reconciled opening record";

    target.textContent =
      "Historical opening balance: " + format(opening.totalCents) +
      " · Direct: " + format(opening.directCents) +
      " · Team: " + format(opening.teamCents) +
      " · " + status + ". Payout eligibility is checked separately.";
    target.hidden = false;
  }

  function inferRewardsPayload(payload) {
    const data = unwrapApiPayload(payload);

    if (!verifiedPayloads.has(data)) {
      throw new Error("Reload rewards to verify current records.");
    }

    verifyOwner(data, true);

    return {
      member: normalizeMember(
        data.member || data.profile || data.user
      ),
      profile: {},
      support: isObject(data.support) ? data.support : {},
      summary: data.summary,
      rewardAccount: data.rewardAccount || null,
      rewards: Array.isArray(data.rewards)
        ? data.rewards
        : data.transactions,
      payouts: data.payouts,
      payments: data.membershipPayments,
      cycles: [],
      notices: defaultNotices(state.member),
      raw: data,
    };
  }

  function applyMember(member = {}) {
    state.member = normalizeMember(
      member,
      state.profile || {}
    );

    const fullName = state.member.fullName;
    const firstName = state.member.firstName || "Member";

    const status =
      state.member.memberStatus ||
      state.member.status ||
      "payment_pending";

    const paymentStatus = state.member.payment_status || "";
    const approvalStatus = state.member.approval_status || "";

    const accessLevel =
      state.member.accessLevel ||
      state.member.tier ||
      "member";

    const paid = isPaidActive(state.member);
    const pending = isPendingPayment(state.member);
    const bad = isBadStatus(state.member);

    const visibleStatus = paid
      ? "Active"
      : bad
        ? "Membership Review Required"
        : pending
          ? "Payment Required"
          : getStatusLabel(status);

    setText("[data-member-name]", fullName);
    setText("[data-member-full-name]", fullName);
    setText("[data-member-first-name]", firstName);
    setText("[data-member-email]", state.member.email || "");
    setText("[data-member-status]", visibleStatus);

    setText(
      "[data-member-tier]",
      titleCase(state.member.tier || "VIP Member")
    );

    setText("[data-member-access-level]", titleCase(accessLevel));
    setText("[data-member-accesslevel]", titleCase(accessLevel));

    setText(
      "[data-member-joined-at]",
      formatDate(state.member.joinedAt)
    );

    setText(
      "[data-payment-status]",
      state.entitlements?.membershipType === "founder"
        ? paid
          ? "Lifetime payment verified"
          : "Founder review required"
        : getStatusLabel(paymentStatus || "Status unavailable")
    );

    setText(
      "[data-approval-status]",
      getStatusLabel(
        approvalStatus ||
        (paid ? "auto_approved" : "payment_pending")
      )
    );

    setText(
      "[data-portal-access]",
      paid ? "Enabled" : "Membership review required"
    );

    const founder =
      state.entitlements?.membershipType === "founder";

    setText(
      "[data-activation-fee]",
      money(state.member.activationFeeAmount)
    );

    setText(
      "[data-monthly-fee]",
      founder
        ? "$0.00 — lifetime membership"
        : `${money(state.member.monthlyFeeAmount)}/month`
    );

    setText(
      "[data-billing-day]",
      founder
        ? "No monthly billing"
        : `${CONFIG.billingDay}th monthly`
    );

    setText(
      "[data-next-billing-date]",
      founder
        ? "Not applicable"
        : formatDate(
            state.member.nextBillingDate,
            "Not confirmed"
          )
    );

    setText("[data-payout-window]", CONFIG.payoutWindow);

    setText(
      "[data-referral-reward-amount]",
      money(CONFIG.referralRewardAmount)
    );

    setText("#memberName, #cardMemberName", fullName);
    setText("#memberEmail", state.member.email);

    setText(
      "#membershipStatus, #cardMemberStatus",
      visibleStatus
    );

    setText(
      "#memberCardStatus, #cardStatusText",
      "Checking card information"
    );

    setText(
      "#paymentStatus",
      founder
        ? paid
          ? "Lifetime payment verified"
          : "Founder review required"
        : getStatusLabel(paymentStatus)
    );

    setText(
      "#cardMemberTier",
      founder ? "Lifetime Founder" : "Member"
    );

    setText(
      "#membershipPlanDetails",
      founder
        ? "Founder membership. No $25 enrollment or $20 monthly charges. Founders may recruit and earn referral rewards."
        : "$25 one-time enrollment and $20 monthly on the 10th. Missed payments pause benefits; your referral team remains saved."
    );

    setHidden(
      "#founderRewardsPanel",
      !founder || !paid
    );

    setText(
      "#founderRewardsDetails",
      founder && paid
        ? `${state.entitlements.founderState} · Seat ${state.entitlements.founderSeatNumber} of 100. Recorded pool shares are shown below; distributions occur every three months.`
        : "Founder membership review required."
    );

    document
      .querySelectorAll("#membershipReviewLink")
      .forEach((node) => {
        node.href = founder
          ? "/founders.html"
          : "/portal/billing.html";

        node.hidden = paid;
      });

    document.body.dataset.memberName = fullName;
    document.body.dataset.memberEmail = state.member.email || "";
    document.body.dataset.memberStatus = status;
    document.body.dataset.memberPaymentStatus = paymentStatus;
    document.body.dataset.memberApprovalStatus = approvalStatus;
    document.body.dataset.memberAccessLevel = accessLevel;

    document.body.dataset.memberId =
      state.member.id || state.member.signupId || "";

    document.body.dataset.portalAccess =
      paid ? "enabled" : "payment_required";

    document
      .querySelectorAll("[data-paid-only]")
      .forEach((node) => {
        node.hidden = !paid;
      });

    document
      .querySelectorAll("[data-payment-required-only]")
      .forEach((node) => {
        node.hidden = !isPendingPayment(state.member);
      });

    document
      .querySelectorAll("[data-member-status-pill]")
      .forEach((node) => {
        node.textContent = visibleStatus;
        node.dataset.status =
          paid ? "active" : bad ? "error" : "pending";

        node.classList.toggle("pending", !paid && !bad);
        node.classList.toggle("error", bad);
      });
  }

  function applySupport(support = {}) {
    state.support = isObject(support) ? support : {};

    const candidate = normalizeText(state.support.email);

    const email =
      /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(
        candidate
      )
        ? candidate
        : "support@cardleorewards.com";

    setText("[data-support-email]", email);

    setText(
      "[data-support-phone]",
      normalizeText(state.support.phone, "Not listed")
    );

    setText(
      "[data-support-hours]",
      normalizeText(state.support.hours, "Not listed")
    );

    document
      .querySelectorAll("[data-support-email-link]")
      .forEach((node) => {
        node.textContent = email;
        node.href = `mailto:${email}`;
      });
  }

  function buildDefaultRewards() {
    // Program examples are not financial awards.
    return [];
  }

  function buildComputedSummary(summary = {}, rewards = []) {
    if (summary.ledgerSource !== "clr") {
      throw new Error("Reward ledger could not be verified.");
    }

    const value = (key) => recordedAmount(summary[key]);

    return {
      totalRewards: rewards.length,

      activeRewards: rewards.filter(
        (row) => row.awardStatus === "available"
      ).length,

      pendingRewards: rewards.filter(
        (row) =>
          ["held", "reserved", "processing"].includes(
            row.awardStatus
          )
      ).length,

      countsBasis: "recent_recorded_awards",

      totalRewardsEarned: value("totalRewardsEarned"),
      totalRewardsPaid: value("totalRewardsPaid"),

      available: value("availableRewardsBalance"),
      held: value("heldRewardsBalance"),
      reserved: value("reservedRewardsBalance"),
      processing: value("processingRewardsBalance"),
      reversed: value("reversedRewardsAmount"),

      directReferralEarned: value("totalDirectReferralEarned"),
      overrideEarned: value("totalOverrideEarned"),
      bonus: value("totalRecruitmentBonusEarned"),

      founderAwarded: value("founderPoolAwarded"),
      companyBuildingPending: value("founderPoolPending"),
      companyBuildingReleased: value("founderPoolPaid"),

      accessLevel:
        state.entitlements?.membershipType === "founder"
          ? "Lifetime Founder"
          : "Member",

      statusLabel: "Verified records",
    };
  }

  function applySummary(
    summary = {},
    rewards = [],
    rewardAccount = null
  ) {
    state.summary = buildComputedSummary(
      summary,
      rewards,
      rewardAccount
    );

    const s = state.summary;

    setText("[data-total-rewards]", formatNumber(s.totalRewards));
    setText("[data-active-rewards]", formatNumber(s.activeRewards));
    setText("[data-pending-rewards]", formatNumber(s.pendingRewards));

    setText(
      "[data-rewards-counts-basis]",
      "Recent recorded awards"
    );

    setText("[data-rewards-access-level]", s.accessLevel);

    setText(
      "[data-rewards-status-label], #rewardStatusBadge",
      s.statusLabel
    );

    setText("[data-total-points]", formatPoints());

    const values = [
      [
        "[data-total-rewards-earned], #lifetimeRewardsEarned",
        s.totalRewardsEarned,
      ],
      [
        "[data-total-rewards-paid], #loadedAllowance",
        s.totalRewardsPaid,
      ],
      [
        "[data-company-building-pending], #founderSharesPending",
        s.companyBuildingPending,
      ],
      [
        "[data-company-building-released], #founderSharesPaid",
        s.companyBuildingReleased,
      ],
      [
        "[data-direct-referral-earned], #directEarnings",
        s.directReferralEarned,
      ],
      [
        "[data-override-earned], #teamEarnings",
        s.overrideEarned,
      ],
      [
        "[data-current-balance], #availableAllowance",
        s.available,
      ],
      [
        "[data-held-rewards], #pendingEarnings",
        s.held,
      ],
      [
        "[data-reserved-rewards]",
        s.reserved,
      ],
      [
        "[data-processing-rewards]",
        s.processing,
      ],
      [
        "#approvedAllowance",
        Math.round((s.reserved + s.processing) * 100) / 100,
      ],
      [
        "[data-recruitment-bonus-earned], #recruitmentBonusesEarned",
        s.bonus,
      ],
      [
        "[data-reversed-rewards], #reversedRewards",
        s.reversed,
      ],
      [
        "[data-founder-pool-awarded], #founderSharesAwarded",
        s.founderAwarded,
      ],
    ];

    values.forEach(([selector, value]) => {
      setText(selector, money(value));
    });
  }

  function normalizeReward(reward = {}, index = 0) {
    if (
      reward.ledgerSource !== "clr" ||
      (
        reward.memberId &&
        reward.memberId !== state.member?.id
      ) ||
      !awardStatuses.has(reward.awardStatus) ||
      (
        reward.currencyCode &&
        reward.currencyCode !== "USD"
      )
    ) {
      throw new Error("Reward record could not be verified.");
    }

    return {
      id: normalizeText(
        reward.id,
        `reward-${index + 1}`
      ),

      title: normalizeText(
        reward.title || reward.transactionType,
        "Recorded reward"
      ),

      description: normalizeText(
        reward.description,
        "Recorded reward activity. Payout eligibility is verified separately."
      ),

      category: normalizeText(
        reward.transactionType || reward.category,
        "Member Reward"
      ),

      status: reward.awardStatus,
      amount: recordedAmount(reward.amount),

      expiresAt: reward.expiresAt || null,

      redeemedAt:
        reward.awardStatus === "paid"
          ? reward.paidAt || null
          : null,

      createdAt:
        reward.postedAt ||
        reward.createdAt ||
        null,

      code: normalizeText(reward.referenceId),

      ctaLabel: normalizeText(
        reward.ctaLabel,
        "View Details"
      ),

      ctaHref: safeRewardLink(
        reward.ctaHref || reward.link || "#"
      ),

      metadata: {},
    };
  }

  function buildEmptyRewardHtml() {
    return `
      <div style="
        padding:20px;
        border-radius:20px;
        background:rgba(255,255,255,0.03);
        border:1px solid rgba(255,255,255,0.08);
        color:rgba(244,234,211,0.76);
      ">
        <strong style="display:block;color:#f8f3e8;font-size:1rem;margin-bottom:8px;">
          No recorded rewards yet
        </strong>
        <span>
          Your next Card Leo Rewards activity will appear here once rewards, referrals, or payouts are issued.
        </span>
      </div>
    `;
  }

  function rewardCardHtml(reward) {
    const tone = normalizeStatusTone(reward.status);
    const badge = badgeStyles(tone);

    const valueLabel =
      reward.amount !== null &&
      reward.amount !== undefined &&
      reward.amount !== ""
        ? money(reward.amount)
        : "Unavailable";

    return `
      <article style="
        display:grid;
        gap:14px;
        padding:20px;
        border-radius:22px;
        background:linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.02));
        border:1px solid rgba(255,255,255,0.08);
        box-shadow:0 18px 40px rgba(0,0,0,0.22);
      ">
        <div style="
          display:flex;
          align-items:flex-start;
          justify-content:space-between;
          gap:12px;
          flex-wrap:wrap;
        ">
          <div>
            <span style="
              display:inline-flex;
              align-items:center;
              justify-content:center;
              padding:6px 10px;
              border-radius:999px;
              font-size:0.72rem;
              letter-spacing:0.08em;
              text-transform:uppercase;
              color:rgba(244,234,211,0.78);
              background:rgba(255,255,255,0.05);
              border:1px solid rgba(255,255,255,0.08);
            ">
              ${escapeHtml(titleCase(reward.category))}
            </span>

            <h3 style="margin:10px 0 6px;color:#f8f3e8;font-size:1.12rem;line-height:1.2;">
              ${escapeHtml(titleCase(reward.title))}
            </h3>

            <p style="margin:0;color:rgba(244,234,211,0.76);line-height:1.65;font-size:0.95rem;">
              ${escapeHtml(reward.description)}
            </p>
          </div>

          <span style="
            display:inline-flex;
            align-items:center;
            justify-content:center;
            padding:8px 12px;
            border-radius:999px;
            font-size:0.78rem;
            font-weight:700;
            letter-spacing:0.04em;
            background:${badge.background};
            color:${badge.color};
            border:${badge.border};
          ">
            ${escapeHtml(getStatusLabel(reward.status))}
          </span>
        </div>

        <div style="
          display:grid;
          grid-template-columns:repeat(auto-fit, minmax(140px, 1fr));
          gap:12px;
        ">
          ${[
            ["Reward Value", valueLabel],
            [
              "Posted / Added",
              reward.createdAt
                ? formatDate(reward.createdAt)
                : "—",
            ],
            [
              "Expires",
              reward.expiresAt
                ? formatDate(reward.expiresAt)
                : "Not recorded",
            ],
            [
              "Redeemed / Paid",
              reward.redeemedAt
                ? formatDate(reward.redeemedAt)
                : "Not recorded",
            ],
          ]
            .map(
              ([label, value]) => `
                <div style="
                  padding:14px;
                  border-radius:16px;
                  background:rgba(255,255,255,0.03);
                  border:1px solid rgba(255,255,255,0.07);
                ">
                  <div style="
                    font-size:0.78rem;
                    color:rgba(244,234,211,0.64);
                    margin-bottom:6px;
                    letter-spacing:0.04em;
                    text-transform:uppercase;
                  ">
                    ${escapeHtml(label)}
                  </div>
                  <div style="font-size:0.98rem;color:#f8f3e8;font-weight:700;">
                    ${escapeHtml(value)}
                  </div>
                </div>
              `
            )
            .join("")}
        </div>

        <div style="
          display:flex;
          align-items:center;
          justify-content:space-between;
          flex-wrap:wrap;
          gap:12px;
        ">
          <div style="color:rgba(244,234,211,0.72);font-size:0.92rem;">
            ${
              reward.code
                ? `<strong style="color:#f4ead3;">Reference:</strong> ${escapeHtml(reward.code)}`
                : `<strong style="color:#f4ead3;">Last updated:</strong> ${escapeHtml(
                    formatDateTime(
                      reward.createdAt ||
                      reward.expiresAt ||
                      reward.redeemedAt
                    )
                  )}`
            }
          </div>

          ${
            reward.ctaHref && reward.ctaHref !== "#"
              ? `
                <a href="${escapeHtml(reward.ctaHref)}" style="
                  display:inline-flex;
                  align-items:center;
                  justify-content:center;
                  padding:12px 16px;
                  border-radius:14px;
                  border:0;
                  font-weight:700;
                  text-decoration:none;
                  background:linear-gradient(135deg, rgba(216,176,94,0.95), rgba(162,124,48,0.96));
                  color:#140f07;
                  box-shadow:0 14px 30px rgba(216,176,94,0.18);
                ">
                  ${escapeHtml(reward.ctaLabel)}
                </a>
              `
              : `
                <span style="
                  display:inline-flex;
                  align-items:center;
                  justify-content:center;
                  padding:12px 16px;
                  border-radius:14px;
                  border:1px solid rgba(255,255,255,0.08);
                  font-weight:700;
                  color:rgba(244,234,211,0.72);
                  background:rgba(255,255,255,0.04);
                ">
                  Details
                </span>
              `
          }
        </div>
      </article>
    `;
  }

  function renderRewards(rewards = []) {
    const containers = document.querySelectorAll(
      "[data-rewards-grid], #rewards-grid, #portal-rewards-grid, #rewardsList"
    );

    if (!containers.length) return;

    const sourceRewards = rewards;
    const normalized = sourceRewards.map(normalizeReward);

    containers.forEach((container) => {
      container.innerHTML = normalized.length
        ? normalized.map(rewardCardHtml).join("")
        : buildEmptyRewardHtml();
    });
  }

  function normalizeNotice(notice = {}, index = 0) {
    return {
      id: normalizeText(
        notice.id || `notice-${index + 1}`
      ),

      title: normalizeText(
        notice.title ||
        notice.name ||
        `Reward Notice ${index + 1}`
      ),

      body: normalizeText(
        notice.body ||
        notice.message ||
        notice.description,
        "Important Card Leo Rewards update available."
      ),
    };
  }

  function defaultNotices(member = {}) {
    const founder =
      state.entitlements?.membershipType === "founder";

    return [
      {
        id: "membership-status",
        title: isPaidActive(member)
          ? "Membership active"
          : "Membership review required",

        body: founder
          ? "The $1,000 lifetime founder membership replaces the $25 enrollment and $20 monthly membership charges. Founders may recruit."
          : "$25 one-time enrollment and $20 monthly. Missed payments pause benefits; your referral team remains saved.",
      },
      {
        id: "referral-rewards",
        title: "Verified referral rewards",
        body:
          "$7 direct and $1 second-level rewards come from qualifying paid $20 membership payments. Signup approval alone is not an earned reward. Each additional 10 qualifying personal recruits earns a $100 bonus, subject to verification.",
      },
      {
        id: "founder-pool",
        title: "Founder pool",
        body:
          "$2 from each paid $20 membership goes to one shared founder pool. Founder shares are divided equally among eligible founders; distributions occur every three months. A state has at most 100 founders. Only recorded shares appear as your earnings.",
      },
      {
        id: "payout-checks",
        title: "Payout requirements",
        body:
          "Payouts require a 30-day hold, at least four qualifying personal recruits, and the verified payout workflow. An available reward balance does not prove payout approval or a funded card balance.",
      },
    ];
  }

  function renderNotices(notices = []) {
    const containers = document.querySelectorAll(
      "[data-rewards-notices], [data-notices-list], #rewards-notices, #noticesList"
    );

    if (!containers.length) return;

    const list = notices.length
      ? notices.map(normalizeNotice)
      : defaultNotices(state.member || {});

    containers.forEach((container) => {
      container.innerHTML = list
        .map(
          (item) => `
            <div style="
              padding:16px;
              border-radius:18px;
              background:rgba(255,255,255,0.035);
              border:1px solid rgba(255,255,255,0.07);
              margin-bottom:12px;
            ">
              <strong style="display:block;color:#f8f3e8;margin-bottom:6px;">
                ${escapeHtml(item.title)}
              </strong>
              <p style="margin:0;color:rgba(244,234,211,0.72);line-height:1.6;">
                ${escapeHtml(item.body)}
              </p>
            </div>
          `
        )
        .join("");
    });
  }

  function renderCycles() {
    const s = state.summary;

    setHtml(
      "[data-rewards-cycles], [data-cycles-list], #rewards-cycles",
      `<div style="color:rgba(244,234,211,0.72);line-height:1.6;">
        Founder pool distributions occur every three months.
        Recorded shares pending: ${escapeHtml(
          money(s?.companyBuildingPending)
        )}.
        Recorded shares paid: ${escapeHtml(
          money(s?.companyBuildingReleased)
        )}.
        Pool contributions are not personal rewards.
        Payout eligibility requires separate verification.
      </div>`
    );
  }

  function applyStaticBillingText() {
    const known = state.sessionVerified;
    const founder =
      state.entitlements?.membershipType === "founder";

    setText(
      "[data-static-activation-fee]",
      known
        ? money(founder ? 0 : CONFIG.activationFee)
        : "—"
    );

    setText(
      "[data-static-monthly-fee]",
      known
        ? founder
          ? "$0.00 — lifetime membership"
          : "$20.00/month"
        : "—"
    );

    setText(
      "[data-static-billing-day]",
      known
        ? founder
          ? "No monthly billing"
          : "10th monthly"
        : "Not verified"
    );

    setText(
      "[data-static-approval-method]",
      "Verified payment and membership entitlement"
    );

    setText(
      "[data-static-payout-window]",
      CONFIG.payoutWindow
    );

    setText(
      "[data-static-referral-reward]",
      "$7.00 from a qualifying paid $20 membership"
    );
  }

  function renderPayload(payload) {
    const parsed = inferRewardsPayload(payload);

    // Validate every financial amount before displaying a successful summary.
    buildComputedSummary(
      parsed.summary,
      parsed.rewards || []
    );

    if (!Array.isArray(parsed.rewards)) {
      throw new Error("Reward history could not be verified.");
    }

    parsed.rewards.forEach(normalizeReward);

    state.raw = null;
    state.rewardAccount = null;
    state.rewards = parsed.rewards;

    state.payouts = Array.isArray(parsed.payouts)
      ? parsed.payouts
      : [];

    state.payments = Array.isArray(parsed.payments)
      ? parsed.payments
      : [];

    state.cycles = [];
    state.notices = parsed.notices;

    applySupport(parsed.support);
    applySummary(parsed.summary, parsed.rewards);
    renderRewards(parsed.rewards);
    renderNotices(parsed.notices);
    renderCycles();
    renderRecordedHistory(parsed.raw);
    renderHistoricalOpeningBalance(parsed.raw, state.member?.id);

    setHidden("[data-rewards-ready]", false);

    return true;
  }

  function clearRewardAmounts(
    message =
      "Reward information could not be verified. Please refresh."
  ) {
    renderHistoricalOpeningBalance(null, null);
    state.summary = null;
    state.rewardAccount = null;
    state.rewards = [];
    state.payouts = [];
    state.payments = [];
    state.cycles = [];
    state.raw = null;

    setText(
      [
        "[data-total-rewards]",
        "[data-active-rewards]",
        "[data-pending-rewards]",
        "[data-total-rewards-earned]",
        "[data-total-rewards-paid]",
        "[data-company-building-pending]",
        "[data-company-building-released]",
        "[data-direct-referral-earned]",
        "[data-override-earned]",
        "[data-current-balance]",
        "[data-held-rewards]",
        "[data-reserved-rewards]",
        "[data-processing-rewards]",
        "[data-recruitment-bonus-earned]",
        "[data-reversed-rewards]",
        "[data-founder-pool-awarded]",
        "#pendingEarnings",
        "#approvedAllowance",
        "#availableAllowance",
        "#loadedAllowance",
        "#directEarnings",
        "#teamEarnings",
        "#lifetimeRewardsEarned",
        "#recruitmentBonusesEarned",
        "#reversedRewards",
        "#founderSharesAwarded",
        "#founderSharesPending",
        "#founderSharesPaid",
      ].join(", "),
      "—"
    );

    setText(
      "[data-rewards-status-label], #rewardStatusBadge",
      "Unavailable"
    );

    setText("[data-total-points]", formatPoints());

    setText(
      "[data-rewards-grid], #rewards-grid, #portal-rewards-grid, #rewardsList",
      message
    );

    setText(
      "#recordedAwardsList, #payoutHistoryList, #membershipPaymentList",
      message
    );

    renderCycles();
  }

  function clearFinancialDisplay(message) {
    clearRewardAmounts(message);

    state.referralSummary = null;
    state.recruitmentBonus = null;

    setHidden(
      "[data-paid-only], [data-payment-required-only]",
      true
    );

    setText(
      "[data-activation-fee], [data-monthly-fee], [data-billing-day], [data-next-billing-date]",
      "—"
    );

    setText(
      "[data-portal-access]",
      "Verification required"
    );

    setText(
      "[data-approved-referrals], [data-pending-referrals], #directReferralCount, #teamReferralCount, #pendingReferralCount",
      "—"
    );

    setText(
      "#recruitmentBonusProgress",
      "Recruitment bonus qualification is awaiting verification. Signup counts alone do not confirm a bonus."
    );

    setText(
      "#activityList",
      "Referral information is unavailable."
    );

    setText(
      "#currentCardBalance, #cardAvailableBalance, #lifetimeLoaded, #lifetimeSpent",
      "—"
    );

    setText(
      "#cardDetailStatus, #memberCardStatus, #cardStatusText",
      "Unavailable"
    );

    setText("#cardLastFour, #cardType", "—");
  }

  async function loadReferralSummary() {
    const data = verifyOwner(
      requireResult(
        await fetchJson("/api/portal/referrals")
      )
    );

    const summary = data.summary;

    if (
      !isObject(summary) ||
      summary.ledgerSource !== "clr"
    ) {
      throw new Error(
        "Referral information could not be verified."
      );
    }

    const count = (key) =>
      Number.isSafeInteger(summary[key]) &&
      summary[key] >= 0
        ? summary[key]
        : null;

    state.referralSummary = {
      directReferrals: count("directReferrals"),
      teamReferrals: count("teamReferrals"),
      approvedReferrals: count("approvedReferrals"),
      pendingReferrals: count("pendingReferrals"),
    };

    setText(
      "[data-approved-referrals]",
      formatNumber(
        state.referralSummary.approvedReferrals
      )
    );

    setText(
      "[data-pending-referrals], #pendingReferralCount",
      formatNumber(
        state.referralSummary.pendingReferrals
      )
    );

    setText(
      "#directReferralCount",
      formatNumber(
        state.referralSummary.directReferrals
      )
    );

    setText(
      "#teamReferralCount",
      formatNumber(
        state.referralSummary.teamReferrals
      )
    );

    const bonus = data.recruitmentBonus;

    if (
      bonus &&
      (
        !bonus.memberId ||
        bonus.memberId === state.member.id
      )
    ) {
      const qualified = bonus.qualifyingPersonalRecruits;

      const verified =
        bonus.qualificationPolicyReady === true &&
        Number.isSafeInteger(qualified) &&
        qualified >= 0;

      state.recruitmentBonus = {
        qualificationPolicyReady: verified,
        qualifyingPersonalRecruits:
          verified ? qualified : null,
      };

      if (verified) {
        setText(
          "#recruitmentBonusProgress",
          `${qualified} qualifying personal recruits recorded. Next $100 milestone: ${(Math.floor(qualified / 10) + 1) * 10}. Only recorded bonus awards appear as earnings.`
        );
      }
    }

    if (Array.isArray(data.referrals)) {
      setHtml(
        "#activityList",
        data.referrals.length
          ? data.referrals
              .slice(0, 12)
              .map(
                (row) => `
                  <article class="activity-card">
                    <h3 class="activity-title">
                      ${escapeHtml(
                        row.name ||
                        row.fullName ||
                        "Member"
                      )}
                    </h3>
                    <p class="activity-description">
                      ${escapeHtml(
                        titleCase(
                          row.relationship ||
                          row.level ||
                          "Referral"
                        )
                      )}
                      ·
                      ${escapeHtml(
                        titleCase(
                          row.status ||
                          "Registered"
                        )
                      )}
                    </p>
                    <span class="pill">
                      Reward not itemized
                    </span>
                  </article>
                `
              )
              .join("")
          : '<div class="empty-box">No referrals recorded yet.</div>'
      );
    }
  }

  async function loadCardInformation() {
    const data = requireResult(
      await fetchJson("/api/cards/member-card")
    );

    if (
      !state.sessionVerified ||
      data.member?.id !== state.member?.id
    ) {
      throw new Error("Card identity could not be verified.");
    }

    const card = data.card || data.memberCard || {};
    const balance = data.balance || {};

    const live =
      balance.live === true &&
      ["lithic_card", "lithic_account"].includes(
        balance.source
      ) &&
      balance.currency === "USD";

    const amount = live
      ? recordedAmount(balance.available)
      : null;

    setText(
      "#currentCardBalance, #cardAvailableBalance",
      money(amount)
    );

    const status = normalizeText(
      card.cardStatus ||
      card.card_status ||
      card.status,
      "Not confirmed"
    );

    setText(
      "#cardDetailStatus, #memberCardStatus, #cardStatusText",
      titleCase(status)
    );

    const lastFour = normalizeText(
      card.lastFour || card.last_four
    );

    setText(
      "#cardLastFour",
      /^\d{4}$/.test(lastFour)
        ? `•••• ${lastFour}`
        : "—"
    );

    setText(
      "#cardType",
      titleCase(
        card.cardType ||
        card.card_type ||
        card.type ||
        "Virtual"
      )
    );

    // No independently verified settlement history is returned for these totals.
    setText("#lifetimeLoaded, #lifetimeSpent", "—");
  }

  function renderRecordedHistory(data) {
    verifyOwner(data, true);

    const groups = [
      [
        "#recordedAwardsList",
        data.transactions || data.rewards,
        "awards",
      ],
      [
        "#payoutHistoryList",
        data.payouts,
        "payouts",
      ],
      [
        "#membershipPaymentList",
        data.membershipPayments,
        "payments",
      ],
    ];

    for (const [selector, rows, kind] of groups) {
      if (!Array.isArray(rows)) {
        setText(
          selector,
          "History could not be verified. Please refresh."
        );
        continue;
      }

      try {
        const entries = rows.slice(0, 12).map((row) => {
          const invalidSource =
            kind === "payouts"
              ? row.ledgerSource != null &&
                row.ledgerSource !== "clr"
              : row.ledgerSource !== "clr";

          if (
            invalidSource ||
            (
              row.memberId &&
              row.memberId !== state.member.id
            ) ||
            (
              row.currencyCode &&
              row.currencyCode !== "USD"
            )
          ) {
            throw new Error("Unverified history");
          }

          const amount = recordedAmount(
            kind === "payments"
              ? row.amountCharged
              : row.amount
          );

          const status =
            kind === "awards"
              ? row.awardStatus
              : kind === "payouts"
                ? row.payoutStatus
                : row.paymentStatus;

          if (
            kind === "awards" &&
            !awardStatuses.has(status)
          ) {
            throw new Error("Unverified award");
          }

          const title =
            kind === "awards"
              ? row.title || row.transactionType
              : kind === "payouts"
                ? row.payoutType
                : row.paymentKind;

          // A processing payout's paidAt alias does not prove settlement.
          const date =
            kind === "payouts" && status !== "paid"
              ? row.createdAt
              : row.postedAt ||
                row.paidAt ||
                row.createdAt;

          const refund =
            kind === "payments" &&
            row.refundedAmount != null
              ? recordedAmount(row.refundedAmount)
              : 0;

          return `
            <article class="activity-card">
              <div class="activity-top">
                <div>
                  <h3 class="activity-title">
                    ${escapeHtml(
                      titleCase(title || kind)
                    )}
                  </h3>
                  <p class="activity-description">
                    Recorded: ${escapeHtml(formatDate(date))}
                  </p>
                </div>
                <span class="pill">
                  ${escapeHtml(money(amount))}
                </span>
              </div>
              <div class="activity-meta">
                <span class="pill">
                  ${escapeHtml(
                    titleCase(status || "Status unavailable")
                  )}
                </span>
                ${
                  refund > 0
                    ? `<span class="pill">Refund recorded: ${escapeHtml(money(refund))}</span>`
                    : ""
                }
              </div>
            </article>
          `;
        });

        setHtml(
          selector,
          entries.join("") ||
          `<div class="empty-box">No recorded ${kind} yet.</div>`
        );
      } catch {
        setText(
          selector,
          "History could not be verified. Please refresh."
        );
      }
    }
  }

  async function loadSessionFirst() {
    const result = await fetchJson(CONFIG.meEndpoint);

    if (result.response.status === 401) {
      redirectToLogin();
      return null;
    }

    const data = requireResult(result);
    const member =
      data.member || data.profile || data.user;

    if (!member?.id) {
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
        "Your session could not be verified."
      );
    }

    state.entitlements = e;
    state.sessionVerified = true;
    state.authReady = true;
    state.member = { id: member.id };

    applyMember(member);
    applySupport(data.support);
    applyStaticBillingText();
    renderNotices(defaultNotices(state.member));

    return data;
  }

  async function loadRewardsEnhancement() {
    const data = verifyOwner(
      requireResult(
        await fetchJson(CONFIG.rewardsEndpoint)
      ),
      true
    );

    verifiedPayloads.add(data);

    return renderPayload(data);
  }

  async function loadRewards() {
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async () => {
      state.isLoading = true;
      state.sessionVerified = false;
      state.entitlements = null;

      clearFinancialDisplay(
        "Checking verified reward records…"
      );

      applyStaticBillingText();
      setHidden("#founderRewardsPanel", true);
      setHidden("[data-rewards-loading]", false);

      setStatus(
        getStatusNode(),
        "info",
        "Verifying your membership and rewards…"
      );

      try {
        const session = await loadSessionFirst();

        if (!session) return false;

        if (!isPaidActive(state.member)) {
          setStatus(
            getStatusNode(),
            "warning",
            state.entitlements.membershipType === "founder"
              ? "Your founder membership needs review. Regular enrollment and monthly charges do not apply."
              : "Your membership needs review. Your referral team remains saved."
          );

          return false;
        }

        const results = await Promise.allSettled([
          loadRewardsEnhancement(),
          loadReferralSummary(),
          loadCardInformation(),
        ]);

        const partial = results.some(
          (result) => result.status === "rejected"
        );

        if (results[0].status === "rejected") {
          clearRewardAmounts();
        }

        setStatus(
          getStatusNode(),
          partial ? "warning" : "success",
          partial
            ? "Some information could not be verified. Unavailable amounts are shown as —. Your saved records have not been changed."
            : "Verified rewards loaded. Card balances and payout eligibility are checked separately."
        );

        return !partial;
      } catch (error) {
        state.sessionVerified = false;
        state.entitlements = null;

        clearFinancialDisplay();
        applyStaticBillingText();

        setText(
          "#membershipPlanDetails",
          "Membership information could not be verified. Please refresh or contact support."
        );

        setStatus(
          getStatusNode(),
          "error",
          "Membership or reward verification is temporarily unavailable. Please refresh."
        );

        return false;
      } finally {
        state.isLoading = false;
        setHidden("[data-rewards-loading]", true);
      }
    })();

    try {
      return await loadingPromise;
    } finally {
      loadingPromise = null;
    }
  }

  async function openBillingPortal() {
    // File 36 verifies the current membership before any billing action.
    window.location.href = "/portal/billing.html";
  }

  function bindBillingButtons() {
    document
      .querySelectorAll(
        "[data-billing-portal], [data-open-billing], #billingPortalButton, #manageBillingButton"
      )
      .forEach((button) => {
        if (
          button.dataset.rewardsBillingBound === "true"
        ) {
          return;
        }

        button.dataset.rewardsBillingBound = "true";

        button.addEventListener(
          "click",
          async (event) => {
            event.preventDefault();
            await openBillingPortal();
          }
        );
      });
  }

  function bindLogoutButtons() {
    document
      .querySelectorAll(
        "[data-logout], [data-member-logout], #logoutButton, [data-mobile-logout]"
      )
      .forEach((button) => {
        if (
          button.dataset.rewardsLogoutBound === "true"
        ) {
          return;
        }

        button.dataset.rewardsLogoutBound = "true";

        button.addEventListener(
          "click",
          async (event) => {
            event.preventDefault();

            if (button.disabled) return;

            button.disabled = true;

            try {
              requireResult(
                await fetchJson(
                  CONFIG.logoutEndpoint,
                  { method: "POST" }
                )
              );

              state.sessionVerified = false;
              clearFinancialDisplay("Signed out.");
              window.location.href = CONFIG.loginPage;
            } catch {
              setStatus(
                getStatusNode(),
                "error",
                "Sign out could not be confirmed. Please try again."
              );
            } finally {
              button.disabled = false;
            }
          }
        );
      });
  }

  function bindRefreshButtons() {
    if (refreshBound) return;

    refreshBound = true;

    document.addEventListener(
      "click",
      async (event) => {
        const trigger = event.target?.closest?.(
          "[data-rewards-refresh], #refreshRewardsButton"
        );

        if (!trigger) return;

        event.preventDefault();

        const originalText =
          "value" in trigger
            ? trigger.value
            : trigger.textContent;

        try {
          if ("disabled" in trigger) {
            trigger.disabled = true;
          }

          if ("value" in trigger) {
            trigger.value = "Refreshing...";
          } else {
            trigger.textContent = "Refreshing...";
          }

          await loadRewards();
        } finally {
          if ("disabled" in trigger) {
            trigger.disabled = false;
          }

          if ("value" in trigger) {
            trigger.value = originalText;
          } else {
            trigger.textContent = originalText;
          }
        }
      }
    );
  }

  async function init() {
    if (initialized) return loadingPromise;

    initialized = true;

    bindLogoutButtons();
    bindRefreshButtons();
    bindBillingButtons();

    return loadRewards();
  }

  window.addEventListener("pagehide", () => renderHistoricalOpeningBalance(null, null));

  // Events are refresh hints, never authentication or balance evidence.
  window.addEventListener(
    "cardleo:auth-ready",
    () => {
      if (!state.isLoading) void loadRewards();
    }
  );

  window.addEventListener(
    "cardleo:auth-failed",
    () => {
      if (!state.isLoading) void loadRewards();
    }
  );

  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) void loadRewards();
    }
  );

  window.CardLeoPortalRewards = Object.freeze({
    version: "88",
    mode: "external",

    init,
    reload: loadRewards,

    // Unverified caller-supplied records cannot become the displayed ledger.
    render: renderPayload,

    openBillingPortal,

    getState() {
      return JSON.parse(
        JSON.stringify({
          member: state.member,
          entitlements: state.entitlements,
          summary: state.summary,
          referralSummary: state.referralSummary,
          recruitmentBonus: state.recruitmentBonus,

          rewards: state.rewards.map((row) => ({
            id: row.id,
            title: row.title,
            awardStatus: row.awardStatus,
            amount: row.amount,
            ledgerSource: row.ledgerSource,
          })),

          isLoading: state.isLoading,
          authReady: state.authReady,
          sessionVerified: state.sessionVerified,
        })
      );
    },

    helpers: Object.freeze({
      isPaidActive,
      isPendingPayment,
      isBadStatus,
      getStatusLabel,
      money,
    }),
  });

  void init();
})();