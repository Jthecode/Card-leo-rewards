/**
 * File 22 — founders.html controller.
 *
 * No dependencies.
 *
 * Requires:
 * - Files 15–17
 * - File 21
 * - File 17's founder credential-verification update
 *
 * File 25 supplies the canonical authenticated
 * member and entitlements response.
 *
 * The browser never activates membership or chooses
 * the price, founder seat, or payout amount.
 *
 * Passwords stay in memory.
 * Storage contains retry IDs only, never credentials.
 */

(() => {
  "use strict";

  const $ = id => document.getElementById(id);

  const STATES = new Set(
    (
      "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY " +
      "LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND " +
      "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
    ).split(" ")
  );

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const API = Object.freeze({
    signup: "/api/signup",
    me: "/api/auth/me",
    availability: "/api/founders/availability",
    checkout: "/api/founders/create-checkout-session",
  });

  const form = $("founder-signup-form");
  const stateInput = $("founder-state");

  if (!form || !stateInput) {
    return;
  }

  const submit = $("founder-submit");
  const checkout = $("founder-checkout");

  const availabilityButton =
    $("founder-check-availability");

  let busy = false;
  let ready = false;
  let sessionMember = null;
  let credentials = null;

  let registered = false;
  let resume = false;
  let confirmed = false;
  let awaitingVerification = false;

  let availability = null;
  let availabilityVersion = 0;

  const retryKeys = new Map();

  class FlowError extends Error {
    constructor(code, message, details = null) {
      super(message);

      this.code = code;
      this.details = details;
    }
  }

  const fail = (code, message, details) =>
    new FlowError(code, message, details);

  function show(id, message) {
    const node = $(id);

    if (!node) {
      return;
    }

    node.textContent = message;
    node.hidden = !message;
  }

  function state() {
    const value = stateInput.value;

    return STATES.has(value) ? value : "";
  }

  function consent() {
    return (
      $("founder-agreed").checked &&
      $("founder-purchase-agreement").checked
    );
  }

  function paint() {
    const disabled =
      !ready ||
      busy ||
      confirmed ||
      awaitingVerification;

    submit.disabled = disabled;
    checkout.disabled = disabled;

    availabilityButton.disabled =
      busy || !state();

    submit.textContent = busy
      ? "Please wait…"
      : registered
        ? "Continue to secure checkout"
        : resume
          ? "Resume founder checkout"
          : "Create account & continue";

    checkout.textContent = busy
      ? "Please wait…"
      : "Continue to secure checkout";

    resumeButton.disabled =
      busy || registered;

    statusButton.disabled = busy;

    form.setAttribute(
      "aria-busy",
      String(busy)
    );
  }

  async function request(
    path,
    {
      method = "GET",
      body,
      allowUnauthorized = false,
    } = {}
  ) {
    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      20000
    );

    try {
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",

        headers: {
          Accept: "application/json",

          ...(body
            ? {
                "Content-Type":
                  "application/json",
              }
            : {}),
        },

        ...(body
          ? {
              body: JSON.stringify(body),
            }
          : {}),

        signal: controller.signal,
      });

      let data;

      try {
        data = await response.json();
      } catch {
        throw fail(
          "INVALID_RESPONSE",
          "The server returned an unreadable response. Retry the same request."
        );
      }

      if (
        allowUnauthorized &&
        response.status === 401
      ) {
        return null;
      }

      if (
        !response.ok ||
        data?.success === false ||
        data?.ok === false
      ) {
        const code =
          typeof data?.code === "string"
            ? data.code
            : `HTTP_${response.status}`;

        // Do not render raw provider/database messages or HTML.
        const messages = {
          MEMBER_LOGIN_REQUIRED:
            "Enter the matching founder account email and password, or sign in first.",

          FOUNDER_ACCOUNT_REVIEW_REQUIRED:
            "This account needs its existing member login or a founder billing review.",

          FOUNDER_STATE_MISMATCH:
            "Select the permanent enrollment state saved on your account.",

          FOUNDER_STATE_FULL:
            "This state has no founder places available right now.",

          FOUNDER_UPGRADE_REVIEW_REQUIRED:
            "Your regular subscription needs a billing review before founder checkout.",

          FOUNDER_CHECKOUT_DISABLED:
            "Founder checkout is not enabled yet. Your account can be kept for launch.",

          FOUNDER_PAYMENT_ALREADY_RECORDED:
            "A founder payment is already recorded. Sign in to check activation; do not pay again.",

          FOUNDER_MEMBERSHIP_ALREADY_EXISTS:
            "A founder membership record already exists. Check your member status instead of paying again.",

          FOUNDER_CHECKOUT_EXPIRED:
            "The server confirmed the unpaid checkout expired. You can try again to request a new reservation.",

          SIGNUP_ALREADY_EXISTS:
            "This account already exists. Use Resume for an existing founder signup, or Member login for an existing regular account.",

          SIGNUP_VALIDATION_FAILED:
            "Check the signup details, state, referral code and matching passwords, then try again.",

          SIGNUP_SETUP_INCOMPLETE:
            "Finish signup with the same account details before opening checkout.",

          RATE_LIMITED:
            "Too many requests. Wait before trying again.",
        };

        throw fail(
          code,

          messages[code] ||
            "This request could not be completed. Keep the same account and retry; contact support if it continues.",

          data?.details
        );
      }

      return data;
    } catch (error) {
      if (error instanceof FlowError) {
        throw error;
      }

      throw fail(
        "NETWORK_RETRY_REQUIRED",
        "The request could not be confirmed. Retry with the same account. Do not start a second payment."
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function report(error) {
    show(
      "founder-error",

      error instanceof FlowError
        ? error.message
        : "Unable to complete this request. Please try again."
    );
  }

  function retryIdentity() {
    return (
      credentials?.signupId ||
      sessionMember?.id ||
      "pending-founder"
    );
  }

  function keyForState(reset = false) {
    const scope =
      `cardleo:founder-checkout:v1:` +
      `${retryIdentity()}:${state()}`;

    if (reset) {
      retryKeys.delete(scope);

      try {
        sessionStorage.removeItem(scope);
      } catch {
        // In-memory fallback remains available.
      }

      return null;
    }

    let value = retryKeys.get(scope);

    if (!value) {
      try {
        value = sessionStorage.getItem(scope);
      } catch {
        // Storage can be disabled.
      }
    }

    if (!UUID.test(value || "")) {
      if (
        !globalThis.crypto?.randomUUID
      ) {
        throw fail(
          "BROWSER_UNSUPPORTED",
          "Use an updated browser over HTTPS to start secure checkout."
        );
      }

      value = crypto.randomUUID();
    }

    retryKeys.set(scope, value);

    try {
      sessionStorage.setItem(scope, value);
    } catch {
      // Never store credentials as a fallback.
    }

    return value;
  }

  function resetAvailability() {
    availability = null;

    for (
      const id of [
        "founder-paid-count",
        "founder-reserved-count",
        "founder-available-count",
      ]
    ) {
      $(id).textContent = "—";
    }

    show(
      "founder-availability-checked",
      ""
    );
  }

  async function checkAvailability() {
    const selected = state();

    const version =
      ++availabilityVersion;

    resetAvailability();

    if (!selected) {
      show(
        "founder-availability-status",
        "Choose a state to check current availability."
      );

      return null;
    }

    $("founder-availability").setAttribute(
      "aria-busy",
      "true"
    );

    show(
      "founder-availability-status",
      "Checking current availability…"
    );

    try {
      const response = await request(
        `${API.availability}?state=` +
        encodeURIComponent(selected)
      );

      if (
        version !== availabilityVersion ||
        selected !== state()
      ) {
        return null;
      }

      const data = response?.data;

      if (
        !data ||
        data.stateCode !== selected ||
        data.maximumFounders !== 100 ||
        ![
          data.paidFounders,
          data.reservedSpots,
          data.availableSpots,
        ].every(
          value =>
            Number.isSafeInteger(value) &&
            value >= 0
        ) ||
        (
          data.paidFounders +
          data.reservedSpots +
          data.availableSpots
        ) !== 100 ||
        data.founderPriceCents !== 100000 ||
        data.currency !== "usd" ||
        data.monthlyChargeCents !== 0 ||
        !Number.isFinite(
          Date.parse(data.checkedAt)
        )
      ) {
        throw fail(
          "INVALID_AVAILABILITY",
          "Availability could not be verified. Please check again."
        );
      }

      availability = data;

      $("founder-paid-count").textContent =
        String(data.paidFounders);

      $("founder-reserved-count").textContent =
        String(data.reservedSpots);

      $("founder-available-count").textContent =
        String(data.availableSpots);

      show(
        "founder-availability-status",

        data.availableSpots > 0
          ? "Founder places are currently available. Checkout must still reserve your place."
          : data.paidFounders === 100
            ? "All founder places in this state are sold."
            : "All remaining places are temporarily reserved. Existing reservations may still be resumed."
      );

      show(
        "founder-availability-checked",

        `Checked ${
          new Date(data.checkedAt)
            .toLocaleString()
        }. Availability can change.`
      );

      return data;
    } catch (error) {
      if (
        version === availabilityVersion
      ) {
        resetAvailability();

        show(
          "founder-availability-status",
          "Availability is unavailable. No place has been reserved by this check."
        );
      }

      throw error;
    } finally {
      if (
        version === availabilityVersion
      ) {
        $("founder-availability").setAttribute(
          "aria-busy",
          "false"
        );
      }
    }
  }

  async function refreshSession() {
    const response = await request(
      API.me,
      {
        allowUnauthorized: true,
      }
    );

    const data =
      response?.data || response;

    const member =
      data?.member || data?.user;

    const entitlements =
      data?.entitlements;

    // Only the canonical File 25 response can confirm
    // founder entitlement. Legacy "active" text,
    // URL parameters and storage cannot.
    if (
      !member ||
      !UUID.test(member.id || "") ||
      !(
        data.authenticated === true ||
        response?.authenticated === true ||
        entitlements?.canAccessPortal === true
      )
    ) {
      return false;
    }

    if (
      sessionMember &&
      sessionMember.id !== member.id
    ) {
      throw fail(
        "ACCOUNT_CHANGED",
        "The signed-in account changed. Reload this page before continuing."
      );
    }

    sessionMember = {
      id: member.id,

      email:
        typeof member.email === "string"
          ? member.email
          : "",

      state: STATES.has(member.state)
        ? member.state
        : "",
    };

    $("founder-member-name").textContent =
      [
        member.first_name,
        member.last_name,
      ].filter(
        value => typeof value === "string"
      ).join(" ") || "Card Leo member";

    $("founder-member-email").textContent =
      sessionMember.email;

    $("founder-member-status").textContent =
      entitlements
        ? "Member account checked. Checkout will verify eligibility again."
        : "Member session found. The updated member-status service is needed for founder confirmation.";

    $("founder-member-panel").hidden =
      false;

    $("founder-registration-panel").hidden =
      true;

    submit.hidden = true;
    checkout.hidden = false;

    if (sessionMember.state) {
      stateInput.value =
        sessionMember.state;

      stateInput.disabled = true;
    } else {
      ready = false;

      show(
        "founder-error",
        "Your account needs a valid permanent enrollment state before founder checkout."
      );
    }

    if (
      entitlements?.isLifetimeFounder === true &&
      entitlements.membershipType === "founder" &&
      entitlements.membershipActive === true
    ) {
      const founderState =
        entitlements.founderState;

      const seat =
        entitlements.founderSeatNumber;

      if (
        !STATES.has(founderState) ||
        !Number.isInteger(seat) ||
        seat < 1 ||
        seat > 100
      ) {
        throw fail(
          "INVALID_MEMBERSHIP_STATUS",
          "Founder status needs verification by support."
        );
      }

      confirmed = true;
      awaitingVerification = false;
      credentials = null;

      $("founder-confirmed-panel").hidden =
        false;

      $("founder-confirmed-details").textContent =
        `Verified founder membership: ` +
        `${founderState}, seat ${seat} of 100.`;

      show(
        "founder-payment-status",
        "Your founder membership has been verified by the server."
      );

      checkout.hidden = true;
    } else if (
      entitlements?.membershipType === "founder"
    ) {
      ready = false;

      show(
        "founder-error",
        "A founder record exists but is not currently verified as active. Contact support; do not pay again."
      );
    }

    return true;
  }

  function signupPayload() {
    return {
      membershipType: "founder",

      firstName:
        $("founder-first-name")
          .value.trim(),

      lastName:
        $("founder-last-name")
          .value.trim(),

      email:
        $("founder-email")
          .value.trim()
          .toLowerCase(),

      phone:
        $("founder-phone")
          .value.trim(),

      city:
        $("founder-city")
          .value.trim(),

      state: state(),

      password:
        $("founder-password").value,

      confirmPassword:
        $("founder-confirm-password").value,

      referralCode:
        $("founder-referral-code")
          .value.trim(),

      agreed:
        $("founder-agreed").checked,

      founderPurchaseAgreement:
        $("founder-purchase-agreement")
          .checked,

      source:
        "cardleo_founder_signup",

      signup_page:
        "/founders.html",
    };
  }

  async function openCheckout() {
    if (
      !state() ||
      !consent()
    ) {
      throw fail(
        "CONSENT_REQUIRED",
        "Choose your permanent state and accept both membership acknowledgments."
      );
    }

    const requestKey =
      keyForState();

    let response;

    try {
      response = await request(
        API.checkout,
        {
          method: "POST",

          body: {
            stateCode: state(),

            idempotencyKey:
              requestKey,

            ...(credentials
              ? {
                  signupId:
                    credentials.signupId,

                  email:
                    credentials.email,

                  password:
                    credentials.password,
                }
              : {}),
          },
        }
      );
    } catch (error) {
      if (
        error.code ===
        "FOUNDER_CHECKOUT_EXPIRED"
      ) {
        keyForState(true);
      }

      if (
        [
          "FOUNDER_PAYMENT_ALREADY_RECORDED",
          "FOUNDER_MEMBERSHIP_ALREADY_EXISTS",
        ].includes(error.code)
      ) {
        awaitingVerification = true;

        show(
          "founder-payment-status",
          "A founder purchase or record already exists. Sign in and check your status; do not pay again."
        );
      }

      throw error;
    }

    const data =
      response?.data;

    if (
      data?.checkoutStatus === "complete" &&
      data.paymentVerificationPending === true &&
      data.url === null
    ) {
      awaitingVerification = true;
      credentials = null;

      show(
        "founder-payment-status",
        "Checkout completed. Membership activation is awaiting verified payment processing. Sign in to check your status; do not start another payment."
      );

      return;
    }

    if (
      !data ||
      data.checkoutStatus !== "open" ||
      data.stateCode !== state() ||
      data.amountCents !== 100000 ||
      data.currency !== "usd" ||
      data.monthlyChargeCents !== 0 ||
      data.membershipActivated !== false ||
      !UUID.test(
        data.reservationId || ""
      ) ||
      !Number.isInteger(
        data.seatNumber
      ) ||
      data.seatNumber < 1 ||
      data.seatNumber > 100 ||
      !Number.isFinite(
        Date.parse(data.expiresAt)
      ) ||
      Date.parse(data.expiresAt) <=
        Date.now()
    ) {
      throw fail(
        "INVALID_CHECKOUT",
        "Checkout details could not be verified. Retry the same account; do not start another payment."
      );
    }

    let url;

    try {
      url = new URL(data.url);
    } catch {
      throw fail(
        "INVALID_CHECKOUT_URL",
        "The secure checkout URL could not be verified."
      );
    }

    if (
      url.protocol !== "https:" ||
      url.hostname !== "checkout.stripe.com" ||
      url.username ||
      url.password
    ) {
      throw fail(
        "INVALID_CHECKOUT_URL",
        "The secure checkout URL could not be verified."
      );
    }

    credentials = null;

    $("founder-password").value = "";

    $("founder-confirm-password").value =
      "";

    show(
      "founder-message",
      "Opening Stripe secure checkout…"
    );

    window.location.assign(url.href);
  }

  async function run(action) {
    if (busy) {
      return;
    }

    busy = true;

    show(
      "founder-error",
      ""
    );

    paint();

    try {
      await action();
    } catch (error) {
      report(error);
    } finally {
      busy = false;
      paint();
    }
  }

  const resumeButton =
    document.createElement("button");

  resumeButton.type =
    "button";

  resumeButton.className =
    "button secondary full";

  resumeButton.textContent =
    "Already created a founder account? Resume";

  $("founder-registration-panel")
    .insertBefore(
      resumeButton,
      form
    );

  resumeButton.addEventListener(
    "click",
    () => {
      resume = !resume;

      for (
        const id of [
          "founder-first-name",
          "founder-last-name",
          "founder-phone",
          "founder-city",
          "founder-referral-code",
          "founder-confirm-password",
        ]
      ) {
        $(id).disabled =
          resume;
      }

      resumeButton.textContent =
        resume
          ? "Create a new founder account instead"
          : "Already created a founder account? Resume";

      show(
        "founder-message",

        resume
          ? "Enter your existing founder signup email and password, then select the state already saved on your account."
          : "Enter your details to create a new founder account."
      );

      paint();
    }
  );

  const statusButton =
    document.createElement("button");

  statusButton.type =
    "button";

  statusButton.className =
    "button secondary";

  statusButton.textContent =
    "Check member status";

  $("founder-startup-notice")
    .after(statusButton);

  statusButton.addEventListener(
    "click",
    () => run(async () => {
      if (
        !await refreshSession()
      ) {
        show(
          "founder-payment-status",
          "Sign in using Member login, then return here to check verified membership status. A checkout return link alone does not prove payment."
        );
      }
    })
  );

  form.addEventListener(
    "submit",
    event => {
      event.preventDefault();

      if (
        !ready ||
        confirmed ||
        awaitingVerification
      ) {
        return;
      }

      if (
        !form.reportValidity()
      ) {
        return;
      }

      run(async () => {
        if (
          !consent() ||
          !state()
        ) {
          throw fail(
            "CONSENT_REQUIRED",
            "Select your permanent state and accept both acknowledgments."
          );
        }

        if (!registered) {
          const payload =
            signupPayload();

          if (resume) {
            credentials = {
              email:
                payload.email,

              password:
                payload.password,
            };
          } else {
            if (
              payload.password !==
              payload.confirmPassword
            ) {
              throw fail(
                "PASSWORD_MISMATCH",
                "Passwords must match."
              );
            }

            const snapshot =
              await checkAvailability();

            if (
              !snapshot ||
              snapshot.availableSpots < 1
            ) {
              throw fail(
                "FOUNDER_STATE_FULL",
                "No new founder places are available in this state right now."
              );
            }

            const response =
              await request(
                API.signup,
                {
                  method: "POST",
                  body: payload,
                }
              );

            const member =
              response?.data;

            if (
              !member ||
              !UUID.test(
                member.id || ""
              ) ||
              member.signupComplete !== true ||
              member.requestedMembershipType !==
                "founder" ||
              member.enrollmentState !==
                payload.state ||
              member.email?.toLowerCase() !==
                payload.email
            ) {
              throw fail(
                "SIGNUP_NOT_CONFIRMED",
                "Signup could not be confirmed. Retry using the same details before attempting payment."
              );
            }

            credentials = {
              signupId:
                member.id,

              email:
                payload.email,

              password:
                payload.password,
            };
          }

          registered = true;

          stateInput.disabled =
            true;

          for (
            const input of
              form.querySelectorAll(
                "input:not([type='checkbox'])"
              )
          ) {
            input.disabled = true;
          }

          $("founder-password").value =
            "";

          $("founder-confirm-password").value =
            "";

          show(
            "founder-message",
            "Account details are ready. Founder checkout will verify your account and reserve an available place."
          );
        }

        await openCheckout();
      });
    }
  );

  checkout.addEventListener(
    "click",
    () => {
      if (
        ready &&
        !confirmed &&
        !awaitingVerification
      ) {
        run(openCheckout);
      }
    }
  );

  availabilityButton.addEventListener(
    "click",
    () => run(checkAvailability)
  );

  stateInput.addEventListener(
    "change",
    () => {
      availabilityVersion++;

      resetAvailability();
      paint();

      run(checkAvailability);
    }
  );

  window.addEventListener(
    "pagehide",
    () => {
      credentials = null;

      $("founder-password").value =
        "";

      $("founder-confirm-password").value =
        "";
    }
  );

  window.addEventListener(
    "pageshow",
    event => {
      if (event.persisted) {
        window.location.reload();
      }
    }
  );

  async function initialize() {
    const query =
      new URLSearchParams(
        window.location.search
      );

    const referral =
      query.get("ref") ||
      query.get("referral_code");

    if (
      referral &&
      /^[A-Za-z0-9_-]{3,128}$/.test(referral)
    ) {
      $("founder-referral-code").value =
        referral;
    }

    if (
      query.get("checkout") === "success"
    ) {
      awaitingVerification = true;

      show(
        "founder-payment-status",
        "You returned from checkout. Payment is not confirmed by this link. Sign in and check your member status; do not pay again while verification is pending."
      );
    } else if (
      query.get("checkout") === "canceled"
    ) {
      show(
        "founder-payment-status",
        "Checkout was closed. No payment is assumed. Resume using the same account so the server can check the existing reservation."
      );
    }

    try {
      ready = true;

      await refreshSession();

      $("founder-startup-notice").hidden =
        true;

      if (state()) {
        await checkAvailability();
      }
    } catch (error) {
      ready = false;

      show(
        "founder-startup-notice",
        "Founder checkout could not finish loading. Reload this page or contact support. No payment has been started here."
      );

      report(error);
    } finally {
      paint();
    }
  }

  paint();
  initialize();
})();