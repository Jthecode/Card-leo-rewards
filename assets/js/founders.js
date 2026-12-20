/* Card Leo Rewards — founder signup and checkout controller.
 * Requires the existing signup, member, availability and checkout APIs.
 */
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const form = $("founder-signup-form");
  const stateInput = $("founder-state");

  if (!form || !stateInput) return;

  const API = {
    signup: "/api/signup",
    me: "/api/auth/me",
    availability: "/api/founders/availability",
    checkout: "/api/founders/create-checkout-session"
  };

  const STATES = new Set((
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY " +
    "LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND " +
    "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
  ).split(" "));

  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const submit = $("founder-submit");
  const checkout = $("founder-checkout");
  const checkButton = $("founder-check-availability");

  const resumeButton = document.createElement("button");
  const statusButton = document.createElement("button");

  let busy = false;
  let ready = false;
  let registered = false;
  let resume = false;
  let confirmed = false;
  let awaitingVerification = false;

  let sessionMember = null;
  let credentials = null;
  let lockedState = "";
  let availabilityVersion = 0;

  const retryKeys = new Map();

  class FlowError extends Error {
    constructor(code, message, stage = "", status = 0) {
      super(message);

      this.code = code;
      this.stage = stage;
      this.status = status;
    }
  }

  const fail = (code, message, stage, status) =>
    new FlowError(code, message, stage, status);

  function show(id, message) {
    const node = $(id);

    if (!node) return;

    node.textContent = message || "";
    node.hidden = !message;
  }

  function state() {
    return STATES.has(stateInput.value)
      ? stateInput.value
      : "";
  }

  function consent() {
    return (
      $("founder-agreed").checked &&
      $("founder-purchase-agreement").checked
    );
  }

  function clearPasswords() {
    $("founder-password").value = "";
    $("founder-confirm-password").value = "";
  }

  function paint() {
    const disabled =
      !ready ||
      busy ||
      confirmed ||
      awaitingVerification;

    submit.disabled = disabled;
    checkout.disabled = disabled;

    checkButton.disabled =
      busy || !state();

    stateInput.disabled =
      busy || Boolean(lockedState);

    resumeButton.disabled =
      busy ||
      registered ||
      Boolean(sessionMember);

    statusButton.disabled = busy;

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

    form.setAttribute(
      "aria-busy",
      String(busy)
    );
  }

  const messages = {
    MEMBER_LOGIN_REQUIRED:
      "Sign in to the matching account or enter its email and password to resume.",

    CHECKOUT_IDENTITY_MISMATCH:
      "The signed-in account does not match this signup. Sign out of the other account first.",

    MEMBER_ACCOUNT_BLOCKED:
      "This account cannot currently start checkout. Contact support.",

    FOUNDER_ACCOUNT_REVIEW_REQUIRED:
      "This account requires a founder billing review.",

    FOUNDER_STATE_MISMATCH:
      "Use the permanent enrollment state saved on your account.",

    FOUNDER_STATE_FULL:
      "No new founder places are available in this state.",

    FOUNDER_UPGRADE_REVIEW_REQUIRED:
      "An existing subscription needs billing review before founder checkout.",

    FOUNDER_CHECKOUT_DISABLED:
      "Founder checkout is currently disabled on the server.",

    FOUNDER_STRIPE_MODE_MISMATCH:
      "The server's Stripe mode needs configuration review.",

    FOUNDER_CHECKOUT_VALIDATION_FAILED:
      "The server could not validate the checkout details.",

    FOUNDER_CHECKOUT_UNAVAILABLE:
      "Founder checkout is temporarily unavailable. Retry with the same account.",

    FOUNDER_RESERVATION_REVIEW_REQUIRED:
      "Your reservation needs review. Do not start another payment.",

    FOUNDER_PAYMENT_ALREADY_RECORDED:
      "A founder payment is already recorded. Check member status.",

    FOUNDER_MEMBERSHIP_ALREADY_EXISTS:
      "A founder record already exists. Check member status.",

    FOUNDER_CHECKOUT_EXPIRED:
      "The server confirmed the unpaid checkout expired. You may retry.",

    SIGNUP_ALREADY_EXISTS:
      "This account exists. Use Resume or sign in.",

    SIGNUP_VALIDATION_FAILED:
      "Check your signup fields and password confirmation.",

    SIGNUP_SETUP_INCOMPLETE:
      "Account setup is incomplete. Retry using the same account.",

    SIGNUP_UNAVAILABLE:
      "Account creation could not be confirmed. Use the same details when retrying.",

    RATE_LIMITED:
      "Too many attempts. Wait before retrying."
  };

  async function request(
    path,
    stage,
    options = {}
  ) {
    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      20000
    );

    try {
      const response = await fetch(path, {
        method: options.body
          ? "POST"
          : "GET",

        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",

        headers: {
          Accept: "application/json",

          ...(options.body
            ? {
                "Content-Type": "application/json"
              }
            : {})
        },

        ...(options.body
          ? {
              body: JSON.stringify(options.body)
            }
          : {}),

        signal: controller.signal
      });

      if (
        options.allowUnauthorized &&
        response.status === 401
      ) {
        return null;
      }

      let data;

      try {
        data = await response.json();
      } catch {
        throw fail(
          "INVALID_RESPONSE",
          "The server did not return valid JSON.",
          stage,
          response.status
        );
      }

      if (
        !response.ok ||
        data?.success === false ||
        data?.ok === false
      ) {
        const code =
          typeof data?.code === "string" &&
          /^[A-Z][A-Z0-9_]{1,79}$/.test(data.code)
            ? data.code
            : "HTTP_" + response.status;

        throw fail(
          code,

          messages[code] ||
            "The server could not complete this step.",

          stage,
          response.status
        );
      }

      return data;

    } catch (error) {
      if (error instanceof FlowError) {
        throw error;
      }

      throw fail(
        "NETWORK_RETRY_REQUIRED",

        "The request could not be confirmed. Retry with the same account.",

        stage
      );

    } finally {
      clearTimeout(timer);
    }
  }

  function report(error) {
    const message =
      error instanceof FlowError
        ? error.message +
          " Reference: " +
          error.code +

          (error.stage
            ? " · " + error.stage
            : "") +

          (error.status
            ? " · HTTP " + error.status
            : "")

        : "Unexpected page error. Reload or contact support.";

    show(
      "founder-error",
      message
    );
  }

  async function run(action) {
    if (busy) return;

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

  function retryScope() {
    const id =
      credentials?.signupId ||
      sessionMember?.id ||
      "pending-founder";

    return (
      "cardleo:founder-checkout:v1:" +
      id +
      ":" +
      state()
    );
  }

  function retryKey(reset = false) {
    const scope = retryScope();

    if (reset) {
      retryKeys.delete(scope);

      try {
        sessionStorage.removeItem(scope);
      } catch {}

      return null;
    }

    let key = retryKeys.get(scope);

    if (!key) {
      try {
        key = sessionStorage.getItem(scope);
      } catch {}
    }

    if (!UUID.test(key || "")) {
      if (!globalThis.crypto?.randomUUID) {
        throw fail(
          "BROWSER_UNSUPPORTED",

          "Use an updated browser over HTTPS.",

          "checkout"
        );
      }

      key = crypto.randomUUID();
    }

    retryKeys.set(scope, key);

    try {
      sessionStorage.setItem(
        scope,
        key
      );
    } catch {}

    return key;
  }

  function resetAvailability() {
    for (const id of [
      "founder-paid-count",
      "founder-reserved-count",
      "founder-available-count"
    ]) {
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
        API.availability +
          "?state=" +
          encodeURIComponent(selected),

        "availability"
      );

      if (
        version !== availabilityVersion ||
        selected !== state()
      ) {
        return null;
      }

      const d = response?.data;

      if (
        !d ||
        d.stateCode !== selected ||
        d.maximumFounders !== 100 ||

        ![
          d.paidFounders,
          d.reservedSpots,
          d.availableSpots
        ].every(
          n =>
            Number.isSafeInteger(n) &&
            n >= 0
        ) ||

        d.paidFounders +
          d.reservedSpots +
          d.availableSpots !== 100 ||

        d.founderPriceCents !== 100000 ||
        d.currency !== "usd" ||
        d.monthlyChargeCents !== 0 ||

        !Number.isFinite(
          Date.parse(d.checkedAt)
        )
      ) {
        throw fail(
          "INVALID_AVAILABILITY",

          "Availability details could not be verified.",

          "availability"
        );
      }

      $("founder-paid-count").textContent =
        String(d.paidFounders);

      $("founder-reserved-count").textContent =
        String(d.reservedSpots);

      $("founder-available-count").textContent =
        String(d.availableSpots);

      show(
        "founder-availability-status",

        d.availableSpots > 0
          ? "Places are available. Checkout must still reserve your place."

          : d.paidFounders === 100
            ? "All founder places are sold."

            : "Remaining places are temporarily reserved. Existing reservations may be resumed."
      );

      show(
        "founder-availability-checked",

        "Checked " +
          new Date(d.checkedAt).toLocaleString()
      );

      return d;

    } catch (error) {
      if (
        version === availabilityVersion
      ) {
        show(
          "founder-availability-status",

          "Availability is unavailable. This check reserved no place."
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

      "member status",

      {
        allowUnauthorized: true
      }
    );

    if (!response) {
      return false;
    }

    const d =
      response.data || response;

    const member =
      d.member || d.user;

    const e =
      d.entitlements;

    if (
      !UUID.test(member?.id || "") ||

      !(
        d.authenticated === true ||
        response.authenticated === true ||
        e?.canAccessPortal === true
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

        "The signed-in account changed. Reload before continuing.",

        "member status"
      );
    }

    sessionMember = {
      id: member.id,
      email: member.email || ""
    };

    $("founder-member-name").textContent =
      [
        member.first_name,
        member.last_name
      ]
        .filter(
          v => typeof v === "string"
        )
        .join(" ") || "Card Leo member";

    $("founder-member-email").textContent =
      sessionMember.email;

    $("founder-member-status").textContent =
      "Member session found. Checkout will verify eligibility.";

    $("founder-member-panel").hidden =
      false;

    $("founder-registration-panel").hidden =
      true;

    submit.hidden = true;
    checkout.hidden = false;

    if (STATES.has(member.state)) {
      lockedState = member.state;
      stateInput.value = lockedState;

    } else {
      ready = false;

      show(
        "founder-error",

        "Your account needs a valid permanent enrollment state."
      );
    }

    if (
      e?.isLifetimeFounder === true &&
      e.membershipType === "founder" &&
      e.membershipActive === true
    ) {
      if (
        !STATES.has(e.founderState) ||

        !Number.isInteger(
          e.founderSeatNumber
        ) ||

        e.founderSeatNumber < 1 ||
        e.founderSeatNumber > 100
      ) {
        ready = false;

        throw fail(
          "INVALID_MEMBERSHIP_STATUS",

          "Founder status needs support verification.",

          "member status"
        );
      }

      confirmed = true;
      awaitingVerification = false;

      credentials = null;

      $("founder-confirmed-panel").hidden =
        false;

      $("founder-confirmed-details").textContent =
        "Verified founder membership: " +
        e.founderState +
        ", seat " +
        e.founderSeatNumber +
        " of 100.";

      show(
        "founder-payment-status",

        "Your founder membership has been verified by the server."
      );

      checkout.hidden = true;

    } else if (
      e?.membershipType === "founder"
    ) {
      ready = false;

      show(
        "founder-error",

        "A founder record exists but is not verified as active. Contact support; do not pay again."
      );
    }

    return true;
  }

  function signupPayload() {
    const value = id =>
      $(id).value.trim();

    return {
      membershipType: "founder",

      firstName: value(
        "founder-first-name"
      ),

      lastName: value(
        "founder-last-name"
      ),

      email: value(
        "founder-email"
      ).toLowerCase(),

      phone: value(
        "founder-phone"
      ),

      city: value(
        "founder-city"
      ),

      state: state(),

      password:
        $("founder-password").value,

      confirmPassword:
        $("founder-confirm-password").value,

      referralCode: value(
        "founder-referral-code"
      ),

      agreed:
        $("founder-agreed").checked,

      founderPurchaseAgreement:
        $("founder-purchase-agreement").checked,

      source:
        "cardleo_founder_signup",

      signup_page:
        "/founders.html"
    };
  }

  async function openCheckout() {
    if (
      !ready ||
      confirmed ||
      awaitingVerification
    ) {
      return;
    }

    if (
      !state() ||
      !consent()
    ) {
      throw fail(
        "CONSENT_REQUIRED",

        "Select your state and accept both acknowledgments.",

        "checkout"
      );
    }

    const key = retryKey();

    let response;

    try {
      response = await request(
        API.checkout,

        "checkout",

        {
          body: {
            stateCode: state(),

            idempotencyKey: key,

            ...(credentials
              ? {
                  ...(credentials.signupId
                    ? {
                        signupId:
                          credentials.signupId
                      }
                    : {}),

                  email:
                    credentials.email,

                  password:
                    credentials.password
                }
              : {})
          }
        }
      );

    } catch (error) {
      if (
        error.code ===
        "FOUNDER_CHECKOUT_EXPIRED"
      ) {
        retryKey(true);
      }

      if (
        [
          "FOUNDER_PAYMENT_ALREADY_RECORDED",
          "FOUNDER_MEMBERSHIP_ALREADY_EXISTS"
        ].includes(error.code)
      ) {
        awaitingVerification = true;

        show(
          "founder-payment-status",

          "A founder record exists. Check member status; do not pay again."
        );
      }

      throw error;
    }

    const d = response?.data;

    if (
      d?.checkoutStatus === "complete" &&
      d.paymentVerificationPending === true &&
      d.url === null
    ) {
      awaitingVerification = true;

      credentials = null;

      clearPasswords();

      show(
        "founder-payment-status",

        "Payment verification is pending. Check member status; do not pay again."
      );

      return;
    }

    if (
      !d ||
      d.checkoutStatus !== "open" ||
      d.stateCode !== state() ||

      d.amountCents !== 100000 ||
      d.currency !== "usd" ||

      d.monthlyChargeCents !== 0 ||
      d.membershipActivated !== false ||

      !UUID.test(
        d.reservationId || ""
      ) ||

      !Number.isInteger(
        d.seatNumber
      ) ||

      d.seatNumber < 1 ||
      d.seatNumber > 100 ||

      !Number.isFinite(
        Date.parse(d.expiresAt)
      ) ||

      Date.parse(d.expiresAt) <= Date.now()
    ) {
      throw fail(
        "INVALID_CHECKOUT",

        "Checkout details could not be verified. Keep the same account.",

        "checkout"
      );
    }

    let url;

    try {
      url = new URL(d.url);

    } catch {
      throw fail(
        "INVALID_CHECKOUT_URL",

        "The checkout URL could not be verified.",

        "checkout"
      );
    }

    if (
      url.protocol !== "https:" ||
      url.hostname !== "checkout.stripe.com" ||

      url.username ||
      url.password ||
      url.port
    ) {
      throw fail(
        "INVALID_CHECKOUT_URL",

        "The checkout URL could not be verified.",

        "checkout"
      );
    }

    credentials = null;

    clearPasswords();

    show(
      "founder-message",

      "Opening Stripe secure checkout…"
    );

    window.location.assign(
      url.href
    );
  }

  resumeButton.type = "button";

  resumeButton.className =
    "button secondary full";

  resumeButton.textContent =
    "Already created a founder account? Resume";

  $("founder-registration-panel").insertBefore(
    resumeButton,
    form
  );

  resumeButton.addEventListener(
    "click",

    () => {
      resume = !resume;

      for (const id of [
        "founder-first-name",
        "founder-last-name",
        "founder-phone",
        "founder-city",
        "founder-referral-code",
        "founder-confirm-password"
      ]) {
        $(id).disabled = resume;
      }

      resumeButton.textContent =
        resume
          ? "Create a new founder account instead"
          : "Already created a founder account? Resume";

      show(
        "founder-message",

        resume
          ? "Enter the existing account email, password and saved enrollment state."

          : "Enter your details to create a new founder account."
      );

      paint();
    }
  );

  statusButton.type = "button";

  statusButton.className =
    "button secondary";

  statusButton.textContent =
    "Check member status";

  $("founder-startup-notice").after(
    statusButton
  );

  statusButton.addEventListener(
    "click",

    () => run(async () => {
      if (!await refreshSession()) {
        show(
          "founder-payment-status",

          "Sign in, then return to check your verified membership status."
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
        busy ||
        confirmed ||
        awaitingVerification ||
        !form.reportValidity()
      ) {
        return;
      }

      run(async () => {
        if (
          !state() ||
          !consent()
        ) {
          throw fail(
            "CONSENT_REQUIRED",

            "Select your state and accept both acknowledgments.",

            "signup"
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
                payload.password
            };

          } else {
            if (
              payload.password !==
              payload.confirmPassword
            ) {
              throw fail(
                "PASSWORD_MISMATCH",

                "Passwords must match.",

                "signup"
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

                "No new founder places are available.",

                "availability"
              );
            }

            const response = await request(
              API.signup,

              "signup",

              {
                body: payload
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

              typeof member.email !== "string" ||

              member.email.toLowerCase() !==
                payload.email
            ) {
              throw fail(
                "SIGNUP_NOT_CONFIRMED",

                "Signup could not be verified. If your account was created, use Resume or sign in.",

                "signup"
              );
            }

            credentials = {
              signupId:
                member.id,

              email:
                payload.email,

              password:
                payload.password
            };
          }

          registered = true;

          lockedState =
            state();

          for (
            const input of form.querySelectorAll(
              "input:not([type='checkbox'])"
            )
          ) {
            input.disabled = true;
          }

          clearPasswords();

          show(
            "founder-message",

            "Account details are ready. Checkout will verify your account and reservation."
          );
        }

        await openCheckout();
      });
    }
  );

  checkout.addEventListener(
    "click",

    () => run(openCheckout)
  );

  checkButton.addEventListener(
    "click",

    () => run(checkAvailability)
  );

  stateInput.addEventListener(
    "change",

    () => {
      availabilityVersion++;

      resetAvailability();

      run(checkAvailability);
    }
  );

  window.addEventListener(
    "pagehide",

    () => {
      credentials = null;

      clearPasswords();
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

        "Returned from checkout. Sign in and check verified status; do not pay again."
      );

    } else if (
      query.get("checkout") === "canceled"
    ) {
      show(
        "founder-payment-status",

        "Checkout was closed. Resume with the same account to check the reservation."
      );
    }

    try {
      ready = true;

      await refreshSession();

      $("founder-startup-notice").hidden =
        true;

    } catch (error) {
      ready = false;

      show(
        "founder-startup-notice",

        "Member status could not load. Reload or contact support."
      );

      report(error);

    } finally {
      paint();
    }

    if (
      ready &&
      state()
    ) {
      await run(checkAvailability);
    }
  }

  paint();
  initialize();

})();