// assets/js/portal-billing.js
// File 39: founder-aware billing controller, compatible with File 36.

(function bootBilling() {
  "use strict";

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootBilling, {
      once: true,
    });
    return;
  }

  if (window.CardLeoPortalBilling?.version === "39") return;

  // File 36 already owns this page.
  // Never attach competing payment handlers.
  if (
    document.body.dataset.billingPageVersion === "36" &&
    document.body.dataset.billingController !== "external"
  ) {
    window.CardLeoPortalBilling = Object.freeze({
      version: "39",
      mode: "inline-36",
    });
    return;
  }

  const API = {
    me: "/api/auth/me",
    billingPortal: "/api/billing/portal",
    createCheckout: "/api/billing/create-checkout-session",
    logout: "/api/auth/logout",
    rewards: "/api/portal/rewards",
  };

  const els = {
    enrollmentFeeAmount:
      document.getElementById("enrollmentFeeAmount") ||
      document.createElement("span"),

    enrollmentFeeNote:
      document.getElementById("enrollmentFeeNote") ||
      document.createElement("span"),

    monthlyFeeAmount:
      document.getElementById("monthlyFeeAmount") ||
      document.createElement("span"),

    monthlyFeeNote:
      document.getElementById("monthlyFeeNote") ||
      document.createElement("span"),

    billingDayAmount:
      document.getElementById("billingDayAmount") ||
      document.createElement("span"),

    billingDayNote:
      document.getElementById("billingDayNote") ||
      document.createElement("span"),

    enrollmentTimelineTitle:
      document.getElementById("enrollmentTimelineTitle") ||
      document.createElement("span"),

    enrollmentTimelineCopy:
      document.getElementById("enrollmentTimelineCopy") ||
      document.createElement("span"),

    monthlyTimelineTitle:
      document.getElementById("monthlyTimelineTitle") ||
      document.createElement("span"),

    monthlyTimelineCopy:
      document.getElementById("monthlyTimelineCopy") ||
      document.createElement("span"),

    membershipPlanTitle:
      document.getElementById("membershipPlanTitle") ||
      document.createElement("span"),

    planEnrollmentAmount:
      document.getElementById("planEnrollmentAmount") ||
      document.createElement("span"),

    planMonthlyAmount:
      document.getElementById("planMonthlyAmount") ||
      document.createElement("span"),

    planBillingAnchor:
      document.getElementById("planBillingAnchor") ||
      document.createElement("span"),

    planFounderAmount:
      document.getElementById("planFounderAmount") ||
      document.createElement("span"),

    planFounderSeat:
      document.getElementById("planFounderSeat") ||
      document.createElement("span"),

    refreshBillingButton:
      document.getElementById("refreshBillingButton"),

    billingRecoveryDetails:
      document.getElementById("billingRecoveryDetails") ||
      document.createElement("span"),

    billingPaymentHistory:
      document.getElementById("billingPaymentHistory") ||
      document.createElement("span"),

    statusBanner:
      document.getElementById("statusBanner") ||
      document.createElement("span"),

    logoutButton: document.getElementById("logoutButton"),

    manageBillingButtons: [
      document.getElementById("manageBillingButton"),
      document.getElementById("manageBillingButtonTwo"),
      document.getElementById("manageBillingButtonThree"),
    ].filter(Boolean),

    activateButtons: [
      document.getElementById("activateMembershipButton"),
      document.getElementById("activateMembershipButtonTwo"),
      document.getElementById("activateMembershipButtonThree"),
    ].filter(Boolean),

    cardMemberName:
      document.getElementById("cardMemberName") ||
      document.createElement("span"),

    cardMemberTier:
      document.getElementById("cardMemberTier") ||
      document.createElement("span"),

    cardBillingStatus:
      document.getElementById("cardBillingStatus") ||
      document.createElement("span"),

    cardBillingPlan:
      document.getElementById("cardBillingPlan") ||
      document.createElement("span"),

    billingStatusBadge:
      document.getElementById("billingStatusBadge") ||
      document.createElement("span"),

    memberName:
      document.getElementById("memberName") ||
      document.createElement("span"),

    memberEmail:
      document.getElementById("memberEmail") ||
      document.createElement("span"),

    memberTier:
      document.getElementById("memberTier") ||
      document.createElement("span"),

    membershipStatus:
      document.getElementById("membershipStatus") ||
      document.createElement("span"),

    paymentStatus:
      document.getElementById("paymentStatus") ||
      document.createElement("span"),

    approvalStatus:
      document.getElementById("approvalStatus") ||
      document.createElement("span"),

    stripeCustomer:
      document.getElementById("stripeCustomer") ||
      document.createElement("span"),

    subscriptionId:
      document.getElementById("subscriptionId") ||
      document.createElement("span"),

    nextBillingDate:
      document.getElementById("nextBillingDate") ||
      document.createElement("span"),

    portalAccess:
      document.getElementById("portalAccess") ||
      document.createElement("span"),

    heroCopy:
      document.getElementById("heroCopy") ||
      document.createElement("span"),
  };

  els.manageBillingButtons = [
    ...new Set([
      ...els.manageBillingButtons,
      ...document.querySelectorAll(
        "[data-billing-portal], [data-open-billing]"
      ),
    ]),
  ];

  els.activateButtons = [
    ...new Set([
      ...els.activateButtons,
      ...document.querySelectorAll(
        "[data-start-checkout], [data-complete-activation]"
      ),
    ]),
  ];

  const CONFIG = Object.freeze({
    activationFee: 25,
    monthlyFee: 20,
    billingDay: 10,
    payoutWindow:
      "Founder pool every three months; payouts require verification",
  });

  let initialized = false;
  let eventsBound = false;
  let refreshPromise = null;
  let logoutPending = false;

  let currentMember = null;
  let currentEntitlements = null;
  let sessionVerified = false;
  let sessionPromise = null;
  let actionPromise = null;
  let checkoutPending = false;
  let redirecting = false;

  function normalizeText(value, fallback = "") {
    const text = String(value ?? "").trim();
    return text || fallback;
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

  function isObject(value) {
    return (
      Boolean(value) &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function unwrap(payload) {
    if (!isObject(payload)) return {};
    return isObject(payload.data) ? payload.data : payload;
  }

  function money(value) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value)
    ) {
      return "—";
    }

    const number = value;

    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(Number.isFinite(number) ? number : 0);
  }

  function formatDate(value) {
    if (!value) return "Not confirmed";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "Not confirmed";
    }

    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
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

      if (
        !response.ok ||
        !payload ||
        payload.success === false ||
        payload.ok === false
      ) {
        const error = new Error(
          "This billing request could not be verified."
        );

        error.status = response.status;
        error.code = payload?.code;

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
      throw new Error(
        "Membership verification is unavailable."
      );
    }

    if (
      e.membershipType === "regular" &&
      (e.isLifetimeFounder || !e.requiresMonthlyPayment)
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

  async function redirectIfSessionEnded() {
    if (redirecting) return;

    let ended = false;

    try {
      const data = await fetchJson(API.me);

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
      redirectToLogin();
    }
  }

  function safeStripeUrl(value, hostname) {
    let url;

    try {
      url = new URL(value);
    } catch {
      throw new Error(
        "Secure billing URL could not be verified."
      );
    }

    if (
      url.protocol !== "https:" ||
      url.hostname !== hostname ||
      url.port ||
      url.username ||
      url.password
    ) {
      throw new Error(
        "Secure billing URL could not be verified."
      );
    }

    return url.href;
  }

  function hasSubscriptionHistory(member) {
    return Boolean(
      normalizeText(
        member?.stripe_subscription_id ||
        member?.stripeSubscriptionId
      ) ||
      member?.activation_fee_paid === true ||
      member?.activation_paid_at ||
      member?.activationPaidAt
    );
  }

  function updateButtons() {
    const verified =
      sessionVerified &&
      currentEntitlements?.canAccessPortal === true;

    const founder =
      currentEntitlements?.membershipType === "founder";

    const active = isPaidActive(currentMember);

    const customer = normalizeText(
      currentMember?.stripe_customer_id ||
      currentMember?.stripeCustomerId
    );

    for (const button of els.manageBillingButtons) {
      button.disabled =
        !verified ||
        Boolean(actionPromise) ||
        logoutPending;

      button.textContent = founder
        ? "Review Founder Membership"
        : "Manage Billing";

      if (
        !founder &&
        !/^cus_[A-Za-z0-9_]+$/.test(customer)
      ) {
        button.disabled = true;
      }
    }

    for (const button of els.activateButtons) {
      button.hidden = Boolean(verified && active);

      button.disabled =
        !verified ||
        active ||
        checkoutPending ||
        Boolean(actionPromise) ||
        logoutPending;

      button.textContent = founder
        ? "Review Founder Payment"
        : checkoutPending
          ? "Payment Verification Pending"
          : hasSubscriptionHistory(currentMember)
            ? "Review Outstanding Billing"
            : "Continue Secure Checkout";
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  async function loadPaymentHistory() {
    els.billingPaymentHistory.textContent =
      "Checking payment records…";

    if (!isPaidActive(currentMember)) {
      els.billingPaymentHistory.textContent =
        "Payment history is unavailable while membership needs review. Use billing support or the secure billing portal to review outstanding invoices.";
      return;
    }

    try {
      const owner = currentMember.id;
      const data = await fetchJson(API.rewards);
      const e = readEntitlements(data);

      if (
        !sessionVerified ||
        currentMember.id !== owner ||
        data.member?.id !== owner ||
        [
          "membershipType",
          "membershipActive",
          "canAccessPortal",
          "canUseBenefits",
          "canRecruit",
          "isLifetimeFounder",
          "requiresMonthlyPayment",
          "founderState",
          "founderSeatNumber",
        ].some(
          (key) => e[key] !== currentEntitlements[key]
        ) ||
        data.ledgerSource !== "clr" ||
        data.summary?.ledgerSource !== "clr" ||
        !Array.isArray(data.membershipPayments)
      ) {
        throw new Error("Unverified history.");
      }

      const rows = data.membershipPayments.slice(0, 12);

      if (
        rows.some(
          (row) =>
            row.ledgerSource !== "clr" ||
            (
              row.memberId &&
              row.memberId !== currentMember.id
            ) ||
            !isRecordedAmount(row.amountCharged) ||
            (
              row.currencyCode &&
              row.currencyCode !== "USD"
            ) ||
            (
              row.refundedAmount != null &&
              !isRecordedAmount(row.refundedAmount)
            )
        )
      ) {
        throw new Error("Unverified history.");
      }

      els.billingPaymentHistory.innerHTML = rows.length
        ? rows
            .map(
              (row) => `
                <div class="summary-row">
                  <span>
                    ${escapeHtml(
                      titleCase(
                        row.paymentKind ||
                        "Membership payment"
                      )
                    )}
                    •
                    ${escapeHtml(
                      formatDate(
                        row.paidAt || row.createdAt
                      )
                    )}
                    •
                    ${escapeHtml(
                      titleCase(
                        row.paymentStatus ||
                        "Status unavailable"
                      )
                    )}
                  </span>

                  <strong>
                    ${escapeHtml(
                      new Intl.NumberFormat("en-US", {
                        style: "currency",
                        currency: "USD",
                      }).format(row.amountCharged)
                    )}

                    ${
                      typeof row.refundedAmount === "number" &&
                      row.refundedAmount > 0
                        ? " • Refund recorded"
                        : ""
                    }
                  </strong>
                </div>
              `
            )
            .join("")
        : "No recorded membership payments yet.";
    } catch {
      els.billingPaymentHistory.textContent =
        "Payment records could not be verified. Please refresh.";
    }
  }

  function showBanner(message, type = "") {
    if (!message) {
      els.statusBanner.className = "status-banner";
      els.statusBanner.textContent = "";
      return;
    }

    els.statusBanner.textContent = message;
    els.statusBanner.className =
      `status-banner show ${type}`.trim();
  }

  function getFullName(member) {
    const full =
      normalizeText(member?.fullName) ||
      normalizeText(member?.full_name) ||
      normalizeText(member?.name);

    if (full) return full;

    const first = normalizeText(
      member?.firstName || member?.first_name
    );

    const last = normalizeText(
      member?.lastName || member?.last_name
    );

    return (
      [first, last].filter(Boolean).join(" ") ||
      "Card Leo Member"
    );
  }

  function getTier(member) {
    if (
      currentEntitlements?.membershipType === "founder"
    ) {
      return "Lifetime Founder";
    }

    return normalizeText(
      member?.tier_name ||
      member?.tierName ||
      member?.membership_tier ||
      member?.membershipTier ||
      member?.tier ||
      member?.accessLevel ||
      member?.access_level ||
      "VIP Member"
    );
  }

  function getStatus(member) {
    return normalizeText(
      member?.membership_status ||
      member?.membershipStatus ||
      member?.memberStatus ||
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

  function getApprovalStatus(member) {
    return normalizeText(
      member?.approval_status ||
      member?.approvalStatus ||
      member?.status ||
      ""
    ).toLowerCase();
  }

  function getStatusLabel(member) {
    const status = getStatus(member);

    if (status === "auto_approved") return "Auto Approved";
    if (status === "payment_pending") return "Payment Pending";
    if (status === "pending_payment") return "Payment Pending";

    return titleCase(status || "Not verified");
  }

  function getPaymentLabel(member) {
    const status = getPaymentStatus(member);

    if (status === "current") return "Current";
    if (status === "succeeded") return "Paid";
    if (status === "payment_pending") return "Payment Pending";
    if (status === "unpaid") return "Unpaid";
    if (status === "past_due") return "Past Due";

    return titleCase(status || "Not verified");
  }

  function getApprovalLabel(member) {
    const status = getApprovalStatus(member);

    if (status === "auto_approved") return "Auto Approved";
    if (status === "payment_pending") return "Payment Pending";
    if (status === "pending_payment") return "Payment Pending";

    return titleCase(status || "Not verified");
  }

  function isPaidActive(member) {
    const e = currentEntitlements;

    return Boolean(
      sessionVerified &&
      member?.id === currentMember?.id &&
      e?.membershipActive &&
      e.canAccessPortal &&
      (
        e.membershipType === "regular" ||
        (
          e.membershipType === "founder" &&
          e.isLifetimeFounder
        )
      )
    );
  }

  function statusBadgeClass(label) {
    const value = normalizeText(label).toLowerCase();

    if (
      value.includes("pending") ||
      value.includes("required") ||
      value.includes("past due") ||
      value.includes("unpaid")
    ) {
      return "status-pill pending";
    }

    if (
      value.includes("declined") ||
      value.includes("denied") ||
      value.includes("cancel") ||
      value.includes("suspended")
    ) {
      return "status-pill error";
    }

    return "status-pill";
  }

  function renderMember(member) {
    if (
      !sessionVerified ||
      !member?.id ||
      member.id !== currentMember?.id
    ) {
      return;
    }

    currentMember = {
      ...currentMember,
      ...member,
    };

    const e = currentEntitlements;
    const founder = e.membershipType === "founder";
    const active = isPaidActive(currentMember);

    const name = getFullName(currentMember);
    const tier = founder
      ? "Lifetime Founder"
      : getTier(currentMember);

    const billingLabel = active
      ? founder
        ? "Lifetime Verified"
        : "Billing Active"
      : "Membership Review Required";

    els.cardMemberName.textContent = name;
    els.cardMemberTier.textContent = tier;
    els.cardBillingStatus.textContent = billingLabel;

    els.cardBillingPlan.textContent = founder
      ? "$1,000 Once • Lifetime"
      : "$20 Monthly";

    els.memberName.textContent = name;

    els.memberEmail.textContent = normalizeText(
      currentMember.email,
      "Member account"
    );

    els.memberTier.textContent = tier;

    els.membershipStatus.textContent = active
      ? founder
        ? "Lifetime Founder — Active"
        : "Active"
      : "Review Required";

    els.paymentStatus.textContent = founder
      ? active
        ? "Lifetime payment verified"
        : "Founder payment review"
      : getPaymentLabel(currentMember);

    els.approvalStatus.textContent = active
      ? "Membership verified"
      : "Verification required";

    els.stripeCustomer.textContent = normalizeText(
      currentMember.stripe_customer_id ||
      currentMember.stripeCustomerId,
      "Not linked"
    );

    els.subscriptionId.textContent = founder
      ? "Not applicable — lifetime membership"
      : normalizeText(
          currentMember.stripe_subscription_id ||
          currentMember.stripeSubscriptionId,
          "Not confirmed"
        );

    els.nextBillingDate.textContent = founder
      ? "Not applicable — no monthly membership charge"
      : formatDate(getNextBillingDate(currentMember));

    els.portalAccess.textContent = active
      ? "Benefits & recruiting enabled"
      : "Membership review — team remains saved";

    els.billingStatusBadge.textContent = billingLabel;

    els.billingStatusBadge.className = statusBadgeClass(
      active ? "Active" : "Payment review required"
    );

    els.enrollmentFeeAmount.textContent = founder
      ? "$0"
      : "$25";

    els.enrollmentFeeNote.textContent = founder
      ? "Replaced by the $1,000 lifetime founder membership."
      : "One-time enrollment, not charged again for reactivation.";

    els.monthlyFeeAmount.textContent = founder
      ? "$0"
      : "$20";

    els.monthlyFeeNote.textContent = founder
      ? "No regular monthly membership charge."
      : "Recurring monthly membership.";

    els.billingDayAmount.textContent = founder
      ? "None"
      : "10th";

    els.billingDayNote.textContent = founder
      ? "Lifetime founder membership."
      : "Regular billing schedule; next invoice date is shown only when confirmed.";

    els.planEnrollmentAmount.textContent = founder
      ? "$0 — replaced by lifetime membership"
      : "$25 one time";

    els.planMonthlyAmount.textContent = founder
      ? "$0 — no regular monthly membership charge"
      : "$20/month";

    els.planBillingAnchor.textContent = founder
      ? "Not applicable"
      : "10th monthly";

    els.planFounderAmount.textContent = founder
      ? "$1,000 one time"
      : "Not applicable";

    els.planFounderSeat.textContent = founder
      ? `${normalizeText(e.founderState, "Under review")} • ${
          Number.isInteger(e.founderSeatNumber)
            ? "Seat " + e.founderSeatNumber + " of 100"
            : "Seat under review"
        }`
      : "Not applicable";

    els.membershipPlanTitle.textContent = founder
      ? "Lifetime Founder Membership"
      : "Card Leo Rewards Membership";

    els.enrollmentTimelineTitle.textContent = founder
      ? "$1,000 lifetime membership"
      : "$25 one-time enrollment";

    els.enrollmentTimelineCopy.textContent = founder
      ? "The founder purchase replaces the $25 enrollment and $20 monthly membership fees. Founder state remains permanent, with at most 100 founder seats per state."
      : "Enrollment is paid once. Existing members should review outstanding billing instead of paying enrollment again.";

    els.monthlyTimelineTitle.textContent = founder
      ? "No regular monthly membership charge"
      : "$20 monthly membership";

    els.monthlyTimelineCopy.textContent = founder
      ? "Founders remain eligible for lifetime membership benefits and may still recruit, subject to account and reward verification."
      : "Regular monthly membership is scheduled for the 10th. Only verified payments update membership benefits.";

    els.heroCopy.textContent = founder
      ? "Review your lifetime founder membership. Regular enrollment and monthly membership charges do not apply."
      : active
        ? "Your membership is active. Review your payment method and subscription in the secure billing portal."
        : "Your membership needs review. Your saved referral team remains connected while payments are reviewed.";

    els.billingRecoveryDetails.textContent = founder
      ? "If your founder payment or membership is under review, contact support or review the founder page. Do not pay regular enrollment or monthly membership fees."
      : hasSubscriptionHistory(currentMember)
        ? "You have existing enrollment or subscription history. Use the secure billing portal to review unpaid invoices. Do not create another enrollment checkout."
        : "If you have not completed enrollment, continue secure checkout. If you already paid, refresh your status or contact support before starting another payment.";

    renderLegacyAttributes();
    setStaticText();
    updateButtons();
  }

  function setButtonLoading(buttons, loading, text) {
    for (const button of buttons) {
      button.disabled = loading;

      if (loading) {
        button.textContent = text;
      }
    }

    if (!loading) updateButtons();
  }

  async function loadSession() {
    if (sessionPromise) return sessionPromise;

    sessionPromise = (async () => {
      sessionVerified = false;
      setStaticText();
      updateButtons();

      const data = await fetchJson(API.me);

      const member =
        data.member ||
        data.profile ||
        data.user;

      if (!member?.id) {
        if (data.authenticated === false) {
          await redirectIfSessionEnded();
        }

        throw new Error(
          "Your member billing profile could not be verified."
        );
      }

      const e = readEntitlements(data);

      if (
        data.authenticated !== true &&
        data.requiresPayment !== true &&
        data.requires_payment !== true &&
        e.membershipType !== "founder"
      ) {
        await redirectIfSessionEnded();

        throw new Error(
          "Your session could not be verified."
        );
      }

      currentMember = member;
      currentEntitlements = e;
      sessionVerified = true;

      if (isPaidActive(member)) {
        checkoutPending = false;
      }

      renderMember(member);

      return member;
    })();

    try {
      return await sessionPromise;
    } finally {
      sessionPromise = null;
    }
  }

  async function refreshBilling() {
    if (actionPromise || logoutPending) return;

    if (refreshPromise) return refreshPromise;

    refreshPromise = refreshBillingOnce();

    try {
      return await refreshPromise;
    } finally {
      refreshPromise = null;
    }
  }

  async function refreshBillingOnce() {
    if (els.refreshBillingButton) {
      els.refreshBillingButton.disabled = true;
    }

    els.billingPaymentHistory.textContent =
      "Checking payment records…";

    try {
      await loadSession();

      const active = isPaidActive(currentMember);
      const params = new URLSearchParams(window.location.search);

      const paymentReturn = normalizeText(
        params.get("payment")
      ).toLowerCase();

      const returned = [
        "success",
        "processing",
      ].includes(paymentReturn);

      const canceled = [
        "cancelled",
        "canceled",
      ].includes(paymentReturn);

      showBanner(
        active
          ? "Your membership status was verified on the server."
          : canceled
            ? "Checkout was canceled. Your membership status remains as verified; review the existing payment before trying again."
            : returned
              ? "Checkout return received. Payment is not confirmed here; use Refresh Status or review the existing payment."
              : "Your membership needs review. Your referral team remains saved.",
        active ? "success" : "warning"
      );

      await loadPaymentHistory();
    } catch (error) {
      sessionVerified = false;

      setStaticText();
      updateButtons();

      if (error.status === 401) {
        await redirectIfSessionEnded();
      }

      showBanner(
        "Billing verification is temporarily unavailable. Please refresh; no payment was started.",
        "error"
      );

      els.billingPaymentHistory.textContent =
        "Payment records could not be verified.";
    } finally {
      if (els.refreshBillingButton) {
        els.refreshBillingButton.disabled = false;
      }
    }
  }

  async function openBillingPortal() {
    if (logoutPending || redirecting) return;

    if (actionPromise) return actionPromise;

    const owner = currentMember?.id;

    actionPromise = (async () => {
      setButtonLoading(
        els.manageBillingButtons,
        true,
        "Opening…"
      );

      setButtonLoading(
        els.activateButtons,
        true,
        "Checking…"
      );

      try {
        await loadSession();

        if (
          !owner ||
          currentMember.id !== owner ||
          currentEntitlements.canAccessPortal !== true
        ) {
          throw new Error("Please refresh your account.");
        }

        if (
          currentEntitlements.membershipType === "founder"
        ) {
          window.location.href = "/founders.html";
          return;
        }

        const data = await fetchJson(API.billingPortal, {
          method: "POST",
          body: JSON.stringify({
            return_url:
              window.location.origin +
              "/portal/billing.html",
          }),
        });

        const url = safeStripeUrl(
          data.url ||
          data.billing_portal_url ||
          data.billingPortalUrl,
          "billing.stripe.com"
        );

        window.location.assign(url);
      } catch (error) {
        if (error.status === 401) {
          await redirectIfSessionEnded();
        }

        showBanner(
          error.code === "BILLING_CUSTOMER_NOT_LINKED"
            ? "Your account does not have a linked billing customer. Complete enrollment only if you have not already paid, or contact support."
            : "Secure billing could not be opened. Please refresh or contact billing support. No new enrollment payment was started.",
          "error"
        );
      } finally {
        updateButtons();
      }
    })();

    try {
      return await actionPromise;
    } finally {
      actionPromise = null;
      updateButtons();
    }
  }

  async function startCheckout() {
    if (logoutPending || redirecting) return;

    if (actionPromise || checkoutPending) {
      return actionPromise;
    }

    const owner = currentMember?.id;

    actionPromise = (async () => {
      setButtonLoading(
        els.activateButtons,
        true,
        "Checking…"
      );

      setButtonLoading(
        els.manageBillingButtons,
        true,
        "Checking…"
      );

      try {
        await loadSession();

        if (
          !owner ||
          currentMember.id !== owner ||
          currentEntitlements.canAccessPortal !== true
        ) {
          throw new Error("Please refresh your account.");
        }

        if (
          currentEntitlements.membershipType === "founder"
        ) {
          window.location.href = "/founders.html";
          return;
        }

        if (
          isPaidActive(currentMember) ||
          hasSubscriptionHistory(currentMember)
        ) {
          showBanner(
            "Your account already has membership or subscription history. Use Manage Billing to review unpaid invoices; do not pay enrollment again.",
            "warning"
          );
          return;
        }

        const data = await fetchJson(API.createCheckout, {
          method: "POST",
          body: JSON.stringify({
            signup_id: owner,
          }),
        });

        if (
          data.signup_id !== owner ||
          !/^cs_[A-Za-z0-9_]+$/.test(
            data.session_id || ""
          ) ||
          data.pricing?.activationFee !== 25 ||
          data.pricing?.monthlyFee !== 20 ||
          data.pricing?.billingDay !== 10 ||
          data.pricing?.currency !== "USD" ||
          typeof data.paymentVerificationPending !== "boolean" ||
          data.provisioning?.activatedAtCheckout !== false
        ) {
          throw new Error(
            "Checkout could not be verified."
          );
        }

        if (data.paymentVerificationPending === true) {
          checkoutPending = true;

          showBanner(
            "Your existing checkout is complete and payment verification is pending. No additional payment was started. Refresh your status or contact support.",
            "warning"
          );
          return;
        }

        const url = safeStripeUrl(
          data.url ||
          data.checkout_url ||
          data.checkoutUrl,
          "checkout.stripe.com"
        );

        window.location.assign(url);
      } catch (error) {
        if (error.status === 401) {
          await redirectIfSessionEnded();
        }

        const existing = [
          "MEMBERSHIP_BILLING_ACTION_REQUIRED",
          "EXISTING_SUBSCRIPTION_REQUIRES_ACTION",
          "REGULAR_CHECKOUT_RECONCILIATION_REQUIRED",
        ].includes(error.code);

        showBanner(
          existing
            ? "Existing billing or checkout records need review. Do not pay enrollment again. Use Manage Billing or contact support."
            : "Checkout could not be confirmed. Retry this same account request or contact support; do not create another account or payment.",
          "error"
        );
      } finally {
        updateButtons();
      }
    })();

    try {
      return await actionPromise;
    } finally {
      actionPromise = null;
      updateButtons();
    }
  }

  async function handleLogout() {
    if (!els.logoutButton || logoutPending) return;

    if (
      actionPromise ||
      sessionPromise ||
      refreshPromise
    ) {
      showBanner(
        "Please wait for the current billing verification to finish, then sign out.",
        "warning"
      );
      return;
    }

    logoutPending = true;

    const old = els.logoutButton.textContent;

    els.logoutButton.disabled = true;
    els.logoutButton.textContent = "Logging out…";

    try {
      await fetchJson(API.logout, {
        method: "POST",
      });

      sessionVerified = false;
      currentMember = null;
      currentEntitlements = null;

      updateButtons();
      setStaticText();

      window.location.replace("/login.html");
    } catch {
      els.logoutButton.disabled = false;
      els.logoutButton.textContent = old;

      showBanner(
        "We could not confirm sign out. Please try again.",
        "error"
      );
    } finally {
      logoutPending = false;
    }
  }

  function isRecordedAmount(value) {
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      Number.isSafeInteger(Math.round(value * 100)) &&
      Math.abs(
        value * 100 - Math.round(value * 100)
      ) <= 0.000001
    );
  }

  function redirectToLogin() {
    window.location.replace(
      "/login.html?next=" +
      encodeURIComponent(
        window.location.pathname +
        window.location.search
      )
    );
  }

  function isPendingPayment(member) {
    return Boolean(
      sessionVerified &&
      member?.id === currentMember?.id &&
      currentEntitlements?.requiresMonthlyPayment &&
      !isPaidActive(member)
    );
  }

  function isBadStatus(member) {
    return Boolean(
      sessionVerified &&
      member?.id === currentMember?.id &&
      (
        !currentEntitlements?.canAccessPortal ||
        (
          currentEntitlements?.membershipType === "founder" &&
          !currentEntitlements.membershipActive
        )
      )
    );
  }

  function getNextBillingDate(member) {
    if (
      currentEntitlements?.membershipType === "founder"
    ) {
      return "";
    }

    return (
      member?.next_billing_date ||
      member?.nextBillingDate ||
      member?.current_period_end ||
      member?.currentPeriodEnd ||
      ""
    );
  }

  function setText(selector, value) {
    document.querySelectorAll(selector).forEach((node) => {
      node.textContent = String(value);
    });
  }

  function setStaticText() {
    const known = sessionVerified;

    const founder =
      currentEntitlements?.membershipType === "founder";

    if (!known) {
      setText(
        "#enrollmentFeeAmount, #monthlyFeeAmount, #billingDayAmount, #planEnrollmentAmount, #planMonthlyAmount, #planBillingAnchor, #planFounderAmount, #planFounderSeat, #nextBillingDate",
        "—"
      );

      setText(
        "#membershipStatus, #paymentStatus, #approvalStatus, #portalAccess, #cardBillingStatus, #billingStatusBadge, [data-payment-status], [data-approval-status], [data-portal-access]",
        "Verification required"
      );

      document
        .querySelectorAll(
          "[data-paid-only], [data-payment-required-only]"
        )
        .forEach((node) => {
          node.hidden = true;
        });
    }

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
      "[data-static-payout-window]",
      CONFIG.payoutWindow
    );
  }

  function renderLegacyAttributes() {
    if (!sessionVerified || !currentMember) return;

    const member = currentMember;
    const active = isPaidActive(member);

    const founder =
      currentEntitlements.membershipType === "founder";

    const status = active
      ? "Active"
      : "Membership review required";

    const payment = founder
      ? active
        ? "Lifetime payment verified"
        : "Founder payment review"
      : getPaymentLabel(member);

    const approval = active
      ? "Membership verified"
      : "Verification required";

    const access = active
      ? "Benefits & recruiting enabled"
      : "Membership review — team remains saved";

    setText("[data-member-name]", getFullName(member));

    setText(
      "[data-member-email]",
      normalizeText(member.email, "Member account")
    );

    setText("[data-member-tier]", getTier(member));
    setText("[data-member-status]", status);
    setText("[data-payment-status]", payment);
    setText("[data-approval-status]", approval);
    setText("[data-portal-access]", access);

    document.body.dataset.memberName =
      getFullName(member);

    document.body.dataset.memberEmail =
      normalizeText(member.email);

    document.body.dataset.memberStatus =
      active ? "active" : "review_required";

    document.body.dataset.memberPaymentStatus = founder
      ? active
        ? "paid"
        : "review_required"
      : getPaymentStatus(member);

    document.body.dataset.memberApprovalStatus =
      active ? "verified" : "review_required";

    document.body.dataset.portalAccess =
      active ? "enabled" : "review_required";

    document
      .querySelectorAll("[data-paid-only]")
      .forEach((node) => {
        node.hidden = !active;
      });

    document
      .querySelectorAll("[data-payment-required-only]")
      .forEach((node) => {
        node.hidden = !isPendingPayment(member);
      });
  }

  function handlePaymentQueryParams() {
    const payment = normalizeText(
      new URLSearchParams(
        window.location.search
      ).get("payment")
    ).toLowerCase();

    if (
      ["cancelled", "canceled"].includes(payment)
    ) {
      showBanner(
        "Checkout was canceled. Your saved payment records still need server verification.",
        "warning"
      );
    } else if (
      ["success", "processing"].includes(payment)
    ) {
      showBanner(
        "Checkout return received. This URL does not confirm payment or activate membership. Refresh to verify your status.",
        "warning"
      );
    }
  }

  function bindEvents() {
    if (eventsBound) return;

    eventsBound = true;

    const bind = (buttons, key, action) => {
      buttons.forEach((button) => {
        if (button.dataset[key] === "true") return;

        button.dataset[key] = "true";

        button.addEventListener("click", (event) => {
          event?.preventDefault?.();
          return action();
        });
      });
    };

    bind(
      els.manageBillingButtons,
      "portalBillingBound",
      openBillingPortal
    );

    bind(
      els.activateButtons,
      "portalCheckoutBound",
      startCheckout
    );

    bind(
      els.logoutButton ? [els.logoutButton] : [],
      "portalLogoutBound",
      handleLogout
    );

    bind(
      els.refreshBillingButton
        ? [els.refreshBillingButton]
        : [],
      "portalRefreshBound",
      refreshBilling
    );

    // Event payloads are never identity, payment or membership evidence.
    window.addEventListener("cardleo:auth-ready", () => {
      if (
        !sessionVerified &&
        !sessionPromise &&
        !actionPromise &&
        !logoutPending
      ) {
        void refreshBilling();
      }
    });

    window.addEventListener("cardleo:auth-failed", () => {
      if (
        !sessionPromise &&
        !actionPromise &&
        !logoutPending
      ) {
        void refreshBilling();
      }
    });

    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        void refreshBilling();
      }
    });
  }

  function init() {
    if (initialized) return refreshPromise;

    initialized = true;

    setStaticText();
    updateButtons();
    bindEvents();
    handlePaymentQueryParams();

    return refreshBilling();
  }

  window.CardLeoPortalBilling = Object.freeze({
    version: "39",
    mode: "external",

    init,
    reload: refreshBilling,
    openBillingPortal,
    startCheckout,

    getState() {
      return JSON.parse(
        JSON.stringify({
          member: currentMember,
          entitlements: currentEntitlements,

          loading: Boolean(
            sessionPromise ||
            refreshPromise ||
            actionPromise
          ),

          sessionVerified,
          checkoutPending,
        })
      );
    },

    helpers: Object.freeze({
      isPaidActive,
      isPendingPayment,
      isBadStatus,
      money,
      formatDate,
    }),
  });

  void init();
})();