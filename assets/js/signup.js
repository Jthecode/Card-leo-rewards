/**
 * File 91 — Card Leo Rewards regular signup and live checkout.
 *
 * Requires:
 * - signup.html — File 23
 * - Server Files 15, 18, 19 and 20
 *
 * Regular membership:
 * - $25 enrollment now
 * - $20 monthly from the next eligible 10th
 *
 * Founders use /founders.html.
 *
 * No browser-side activation, commissions, pool credits
 * or payment flags are created here.
 *
 * Passwords are not trimmed, logged, placed in URLs,
 * or saved in browser storage.
 */

(() => {
  "use strict";

  function initialize() {
    const $ = id =>
      document.getElementById(id);

    const form = $("signupForm");
    const submit = $("signupSubmitButton");

    if (
      !form ||
      !submit ||
      form.dataset.signupController === "v2"
    ) {
      return;
    }

    const status = $("signupStatus");
    const startup = $("signupStartup");
    const summary = $("signupErrorSummary");

    if (
      form.dataset.signupVersion !== "2" ||
      !status ||
      !startup ||
      !summary ||
      !$("billingConsent")
    ) {
      submit.disabled = true;

      if (status) {
        status.textContent =
          "Update signup.html to File 23 before using this signup controller.";
      }

      return;
    }

    form.dataset.signupController = "v2";

    const API = Object.freeze({
      signup: "/api/signup",
      checkout: "/api/billing/create-checkout-session",
    });

    const STATES = new Set(
      (
        "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY " +
        "LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND " +
        "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
      ).split(" ")
    );

    const UUID =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const editableIds = [
      "firstName",
      "lastName",
      "email",
      "phone",
      "password",
      "confirmPassword",
      "city",
      "state",
      "referralName",
      "referralCode",
      "interest",
      "goals",
      "agree",
      "billingConsent",
    ];

    const resumeDisabledIds = [
      "firstName",
      "lastName",
      "phone",
      "confirmPassword",
      "city",
      "state",
      "referralName",
      "referralCode",
      "interest",
      "goals",
    ];

    let busy = false;
    let frozen = null;
    let member = null;
    let resume = false;
    let completed = false;
    let leaving = false;
    let referralConflict = false;

    const clean = value =>
      typeof value === "string"
        ? value.trim()
        : "";

    const value = id =>
      $(id)?.value ?? "";

    class SignupFlowError extends Error {
      constructor(code, message, status = 0) {
        super(message);

        this.code = code;
        this.status = status;
      }
    }

    const fail = (
      code,
      message,
      status = 0
    ) =>
      new SignupFlowError(
        code,
        message,
        status
      );

    const resumeButton =
      document.createElement("button");

    resumeButton.id =
      "signupResumeButton";

    resumeButton.type =
      "button";

    resumeButton.className =
      "btn btn-secondary btn-full";

    form.parentElement.insertBefore(
      resumeButton,
      form
    );

    const billingDate =
      document.createElement("p");

    billingDate.id =
      "signupFirstMonthlyCharge";

    billingDate.className =
      "password-hint";

    billingDate.hidden = true;

    $("signup-billing-help").after(
      billingDate
    );

    function message(
      text,
      tone = "info"
    ) {
      status.textContent = text;
      status.className = `signup-status ${tone}`;
      status.dataset.status = tone;
    }

    function clearError() {
      summary.textContent = "";
      summary.hidden = true;

      for (const id of editableIds) {
        $(id)?.removeAttribute(
          "aria-invalid"
        );
      }
    }

    function report(error, stage = "validation") {
      const text =
        error instanceof SignupFlowError
          ? error.message
          : "Unable to complete this request. Keep the same account and try again.";

      const code = error instanceof SignupFlowError &&
        /^[A-Z][A-Z0-9_]{1,79}$/.test(error.code)
        ? error.code
        : "SIGNUP_REQUEST_FAILED";

      const http = Number.isInteger(error?.status) && error.status >= 100 &&
        error.status <= 599 ? ` · HTTP ${error.status}` : "";

      const step = stage === "signup" ? "Account creation" :
        stage === "checkout" ? "Regular Stripe checkout" : "Signup validation";

      const detail = `${text} (Reference: ${code}${http} · ${step})`;

      summary.textContent = detail;
      summary.hidden = false;
      summary.focus();

      message(detail, "error");
    }

    function paint() {
      const locked =
        busy ||
        Boolean(frozen) ||
        completed ||
        leaving;

      for (const id of editableIds) {
        const input = $(id);

        if (input) {
          input.disabled =
            locked ||
            (
              resume &&
              resumeDisabledIds.includes(id)
            );
        }
      }

      submit.disabled =
        busy ||
        completed ||
        leaving ||
        referralConflict;

      submit.textContent = busy
        ? "Please wait…"
        : completed
          ? "Payment verification pending"
          : frozen
            ? member
              ? "Retry secure checkout"
              : "Retry the same signup"
            : resume
              ? "Resume regular membership checkout"
              : "Continue To Secure Payment";

      resumeButton.disabled = locked;

      resumeButton.textContent = resume
        ? "Create a new regular membership account"
        : "Already created an account? Resume checkout";

      form.setAttribute(
        "aria-busy",
        String(busy)
      );

      form.classList.toggle(
        "is-submitting",
        busy
      );
    }

    function invalid(id, text) {
      $(id)?.setAttribute(
        "aria-invalid",
        "true"
      );

      throw fail(
        "VALIDATION_FAILED",
        text,
        400
      );
    }

    function normalizeReferral(
      raw,
      depth = 0
    ) {
      const text = clean(raw);

      if (!text) {
        return "";
      }

      if (
        depth > 3 ||
        text.length > 2048
      ) {
        throw fail(
          "INVALID_REFERRAL_CODE",
          "Enter a valid referral code or invitation link.",
          400
        );
      }

      if (/^https?:\/\//i.test(text)) {
        let url;

        try {
          url = new URL(text);
        } catch {
          throw fail(
            "INVALID_REFERRAL_CODE",
            "The referral link is invalid.",
            400
          );
        }

        if (
          url.username ||
          url.password
        ) {
          throw fail(
            "INVALID_REFERRAL_CODE",
            "Use a referral link without embedded login credentials.",
            400
          );
        }

        const codes = [
          "ref",
          "referral",
          "referral_code",
          "sponsor",
          "code",
        ]
          .flatMap(key =>
            url.searchParams.getAll(key)
          )
          .filter(item => clean(item));

        if (!codes.length) {
          throw fail(
            "INVALID_REFERRAL_CODE",
            "The invitation link does not contain a referral code.",
            400
          );
        }

        const normalized = codes.map(item =>
          normalizeReferral(
            item,
            depth + 1
          )
        );

        if (
          new Set(normalized).size !== 1
        ) {
          throw fail(
            "REFERRAL_CONFLICT",
            "The invitation contains conflicting referral codes. Ask your sponsor for the correct link.",
            400
          );
        }

        return normalized[0];
      }

      const code = text.replace(
        /^(?:ref|referral|referral_code|sponsor|code)=/i,
        ""
      );

      if (
        !/^[A-Za-z0-9._@-]{1,100}$/.test(code)
      ) {
        throw fail(
          "INVALID_REFERRAL_CODE",
          "Enter the exact referral code or a valid invitation link.",
          400
        );
      }

      return code.toLowerCase();
    }

    function updateFounderLink(code) {
      const link =
        $("founderSignupLink");

      if (link) {
        link.href = code
          ? `/founders.html?ref=${encodeURIComponent(code)}`
          : "/founders.html";
      }
    }

    function showReferral(code) {
      const notice =
        $("referralNotice");

      if (notice) {
        notice.textContent = code
          ? "Referral code entered. Your sponsor will be verified by the server before signup completes."
          : "";

        notice.classList.toggle(
          "show",
          Boolean(code)
        );
      }

      updateFounderLink(code);
    }

    function setupReferral() {
      const query =
        new URLSearchParams(
          window.location.search
        );

      const supplied = [
        "ref",
        "referral",
        "referral_code",
        "sponsor",
        "code",
      ]
        .flatMap(key =>
          query.getAll(key)
        )
        .filter(item => clean(item));

      if (!supplied.length) {
        showReferral("");
        return;
      }

      const codes = supplied.map(item =>
        normalizeReferral(item)
      );

      if (
        new Set(codes).size !== 1
      ) {
        throw fail(
          "REFERRAL_CONFLICT",
          "This URL contains different referral codes. Enter the correct code in the referral field before continuing.",
          400
        );
      }

      $("referralCode").value =
        codes[0];

      showReferral(codes[0]);
    }

    function payload() {
      // Preserve password spaces exactly.
      const password =
        value("password");

      const email =
        clean(value("email"))
          .toLowerCase();

      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        email.length > 254
      ) {
        invalid(
          "email",
          "Enter a valid email address."
        );
      }

      if (
        password.length < 8 ||
        password.length > 128
      ) {
        invalid(
          "password",
          "Use a password between 8 and 128 characters."
        );
      }

      if (
        !$("agree").checked ||
        !$("billingConsent").checked
      ) {
        invalid(
          "billingConsent",
          "Accept the terms and recurring membership billing acknowledgment."
        );
      }

      if (resume) {
        return {
          email,
          password,
        };
      }

      if (
        password !==
        value("confirmPassword")
      ) {
        invalid(
          "confirmPassword",
          "Passwords must match."
        );
      }

      const firstName =
        clean(value("firstName"));

      const lastName =
        clean(value("lastName"));

      if (
        firstName.length < 2 ||
        firstName.length > 80
      ) {
        invalid(
          "firstName",
          "Enter a first name between 2 and 80 characters."
        );
      }

      if (
        lastName.length < 2 ||
        lastName.length > 80
      ) {
        invalid(
          "lastName",
          "Enter a last name between 2 and 80 characters."
        );
      }

      const selected =
        value("state");

      if (!STATES.has(selected)) {
        invalid(
          "state",
          "Select your enrollment state."
        );
      }

      const phone =
        clean(value("phone"));

      const phoneDigits =
        phone.replace(/\D/g, "");

      if (
        !phone ||
        !/^[+\d\s().-]+$/.test(phone) ||
        phoneDigits.length < 10 ||
        phoneDigits.length > 15
      ) {
        invalid(
          "phone",
          "Enter a valid phone number."
        );
      }

      const referralCode =
        normalizeReferral(
          value("referralCode")
        );

      showReferral(referralCode);

      return {
        membershipType: "regular",

        firstName,
        lastName,
        email,
        phone,

        city:
          clean(value("city")),

        state:
          selected,

        password,

        confirmPassword:
          value("confirmPassword"),

        referralName:
          clean(value("referralName")),

        referralCode,

        interest:
          clean(value("interest")),

        goals:
          clean(value("goals")),

        agreed: true,
        billingConsent: true,

        source:
          "cardleo_rewards_signup",

        signup_page:
          "/signup.html",
      };
    }

    async function post(path, body) {
      const controller =
        new AbortController();

      const timer = setTimeout(
        () => controller.abort(),
        25000
      );

      try {
        const response = await fetch(
          path,
          {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",

            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },

            body:
              JSON.stringify(body),

            signal:
              controller.signal,
          }
        );

        let data;

        try {
          data = await response.json();
        } catch {
          throw fail(
            "UNREADABLE_RESPONSE",
            "The server returned an unreadable response. Retry with the same account details.",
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
              : `HTTP_${response.status}`;

          const messages = {
            SIGNUP_ALREADY_EXISTS:
              "This account already exists. Use Member Login or resume checkout with its matching email and password.",

            SIGNUP_VALIDATION_FAILED:
              "Check your signup details, enrollment state and password confirmation.",

            INVALID_REFERRAL_CODE:
              "The referral code was not found. Check the exact code with your sponsor.",

            REFERRAL_SPONSOR_NOT_ELIGIBLE:
              "This sponsor cannot currently recruit new members. Confirm the code with your sponsor.",

            MEMBER_LOGIN_REQUIRED:
              "Use the matching account email and password. If another account is signed in, sign out before continuing.",

            CHECKOUT_IDENTITY_MISMATCH:
              "The signed-in account does not match this signup. Sign out of the other account, then retry with these same details.",

            FOUNDER_CHECKOUT_REQUIRED:
              "This account belongs in founder checkout. Use the Founder Membership link; do not pay regular enrollment again.",

            FOUNDER_EXEMPT_FROM_REGULAR_FEES:
              "Founders do not pay regular enrollment or monthly fees. Use Member Login to access your account.",

            MEMBERSHIP_BILLING_ACTION_REQUIRED:
              "Enrollment or subscription history already exists. Sign in and use Billing to recover your membership; do not pay enrollment again.",

            EXISTING_SUBSCRIPTION_REQUIRES_ACTION:
              "A subscription already exists. Sign in and use Billing instead of opening another subscription.",

            CHECKOUT_DISABLED:
              "Membership checkout is not enabled yet. Support must enable regular membership checkout.",

            STRIPE_MODE_MISMATCH:
              "The Stripe secret key and database payment mode do not match.",

            STRIPE_PRICE_NOT_CONFIGURED:
              "Support must configure the $25 enrollment and $20 monthly Stripe prices.",

            MEMBERSHIP_PRICE_MISMATCH:
              "The configured Stripe prices do not match the regular membership charges.",

            REGULAR_CHECKOUT_RECONCILIATION_REQUIRED:
              "An earlier checkout needs review before another payment can be started. Keep the same account.",

            REGULAR_CHECKOUT_UNAVAILABLE:
              "Stripe checkout is temporarily unavailable. Support must review the checkout stage in the server logs.",

            CHECKOUT_SCHEMA_UPDATE_REQUIRED:
              "The billing database schema requires an update before checkout can continue.",

            SIGNUP_SCHEMA_UPDATE_REQUIRED:
              "The signup database schema requires an update before account setup can continue.",

            SIGNUP_REFERRAL_SETUP_INCOMPLETE:
              "Your account was saved. Retry the same signup details to finish referral setup.",

            SIGNUP_UNAVAILABLE:
              "Account creation could not be confirmed. Retry with the same account details.",

            ORIGIN_NOT_ALLOWED:
              "Open the regular signup page on the configured Card Leo Rewards website.",

            SIGNUP_SETUP_INCOMPLETE:
              "Signup setup is incomplete. Retry the same signup details before starting checkout.",

            RATE_LIMITED:
              "Too many requests. Wait before retrying the same request.",
          };

          throw fail(
            code,

            messages[code] ||
              "This request needs retry or support review. Keep the same account and do not start another payment.",

            response.status
          );
        }

        return data;
      } catch (error) {
        if (
          error instanceof SignupFlowError
        ) {
          throw error;
        }

        throw fail(
          "NETWORK_RETRY_REQUIRED",
          "The server response could not be confirmed. Retry with the same account details; do not start a second payment."
        );
      } finally {
        clearTimeout(timer);
      }
    }

    function validateSignup(response) {
      const data =
        response?.data;

      if (
        !data ||
        !UUID.test(data.id || "") ||
        data.email?.toLowerCase() !==
          frozen.email ||
        data.signupComplete !== true ||
        data.requestedMembershipType !==
          "regular" ||
        data.enrollmentState !==
          frozen.state ||
        data.paymentVerified !== false
      ) {
        throw fail(
          "SIGNUP_NOT_CONFIRMED",
          "Signup completion could not be verified. Retry the same details before starting payment."
        );
      }

      return {
        id: data.id,
        email: data.email.toLowerCase(),
      };
    }

    function verifiedCheckout(response) {
      const sessionId =
        response?.session_id ||
        response?.sessionId;

      if (
        !UUID.test(
          response?.signup_id || ""
        ) ||
        !/^cs_[A-Za-z0-9_]+$/.test(
          sessionId || ""
        ) ||
        (
          member &&
          member.id !==
            response.signup_id
        )
      ) {
        throw fail(
          "CHECKOUT_NOT_VERIFIED",
          "The checkout account could not be verified. Retry the same request."
        );
      }

      if (
        response.pricing?.activationFee !== 25 ||
        response.pricing.monthlyFee !== 20 ||
        response.pricing.billingDay !== 10 ||
        response.pricing.currency !== "USD" ||
        response.provisioning
          ?.activatedAtCheckout !== false
      ) {
        throw fail(
          "CHECKOUT_NOT_VERIFIED",
          "Checkout pricing or activation status could not be verified. Do not start another payment."
        );
      }

      if (
        response.paymentVerificationPending === true &&
        response.url === null
      ) {
        return null;
      }

      const raw =
        response.checkout_url ||
        response.checkoutUrl ||
        response.url;

      let url;

      try {
        url = new URL(raw);
      } catch {
        throw fail(
          "INVALID_CHECKOUT_URL",
          "A valid Stripe checkout link was not returned. Retry the same account."
        );
      }

      if (
        url.protocol !== "https:" ||
        url.hostname !== "checkout.stripe.com" ||
        url.username ||
        url.password ||
        (
          url.port &&
          url.port !== "443"
        )
      ) {
        throw fail(
          "INVALID_CHECKOUT_URL",
          "The checkout destination could not be verified. Do not enter payment details."
        );
      }

      return url.href;
    }

    function displayBillingDate(response) {
      const date =
        response.first_monthly_charge_date;

      if (
        typeof date !== "string" ||
        !/^\d{4}-\d{2}-10$/.test(date) ||
        !Number.isFinite(
          Date.parse(
            `${date}T12:00:00Z`
          )
        )
      ) {
        return;
      }

      const formatted =
        new Date(
          `${date}T12:00:00Z`
        ).toLocaleDateString(
          undefined,
          {
            timeZone: "UTC",
            year: "numeric",
            month: "long",
            day: "numeric",
          }
        );

      billingDate.textContent =
        `First $20 monthly charge: ${formatted}.`;

      billingDate.hidden = false;
    }

    async function handleSubmit(event) {
      event.preventDefault();

      if (
        busy ||
        completed ||
        leaving ||
        referralConflict
      ) {
        return;
      }

      clearError();

      if (
        clean(value("website"))
      ) {
        message(
          "Unable to submit this form.",
          "error"
        );

        return;
      }

      if (!frozen) {
        if (
          !form.reportValidity()
        ) {
          return;
        }

        try {
          frozen = payload();
        } catch (error) {
          report(error);
          return;
        }
      }

      busy = true;
      paint();

      let stage = "checkout";

      try {
        if (
          !resume &&
          !member
        ) {
          stage = "signup";

          message(
            "Step 1 of 2: Creating your pending member account…"
          );

          member = validateSignup(
            await post(
              API.signup,
              frozen
            )
          );
        }

        stage = "checkout";

        message(
          "Step 2 of 2: Verifying your account and preparing secure Stripe checkout…"
        );

        const response = await post(
          API.checkout,
          {
            ...(member
              ? {
                  signup_id:
                    member.id,
                }
              : {}),

            email:
              frozen.email,

            password:
              frozen.password,
          }
        );

        const url =
          verifiedCheckout(response);

        displayBillingDate(response);

        if (url === null) {
          completed = true;
          frozen = null;

          $("password").value = "";
          $("confirmPassword").value = "";

          message(
            "Checkout has completed. Payment verification and benefit activation are pending. Use Member Login to check your account; do not pay again.",
            "warning"
          );

          return;
        }

        leaving = true;
        frozen = null;

        $("password").value = "";
        $("confirmPassword").value = "";

        message(
          "Opening Stripe secure checkout…",
          "success"
        );

        window.location.assign(url);
      } catch (error) {
        /*
         * Only explicit pre-creation failures permit editing.
         *
         * Timeouts and 503 responses may follow a committed
         * signup, so retain the same signup snapshot.
         */
        if (
          stage === "signup" &&
          [
            "SIGNUP_VALIDATION_FAILED",
            "INVALID_REFERRAL_CODE",
            "REFERRAL_SPONSOR_NOT_ELIGIBLE",
            "SIGNUP_ALREADY_EXISTS",
          ].includes(error.code)
        ) {
          frozen = null;
        }

        /*
         * A rejected password during resume must remain
         * editable without creating another signup.
         */
        if (
          resume &&
          error.status === 401 &&
          error.code === "MEMBER_LOGIN_REQUIRED"
        ) {
          frozen = null;
        }

        report(error, stage);
      } finally {
        busy = false;
        paint();
      }
    }

    resumeButton.addEventListener(
      "click",
      () => {
        if (
          busy ||
          frozen ||
          completed ||
          leaving
        ) {
          return;
        }

        resume = !resume;

        clearError();

        message(
          resume
            ? "Enter the existing regular account email and password. The server will reuse its eligible checkout or direct you to Billing."
            : "Complete the regular membership signup form."
        );

        paint();
      }
    );

    $("referralCode").addEventListener(
      "input",
      () => {
        if (
          frozen ||
          busy
        ) {
          return;
        }

        referralConflict = false;

        clearError();

        try {
          showReferral(
            normalizeReferral(
              value("referralCode")
            )
          );
        } catch {
          showReferral("");
        }

        paint();
      }
    );

    form.addEventListener(
      "submit",
      handleSubmit
    );

    window.addEventListener(
      "pagehide",
      () => {
        frozen = null;

        $("password").value = "";
        $("confirmPassword").value = "";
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

    try {
      setupReferral();
    } catch (error) {
      referralConflict = true;
      report(error);
    }

    const query =
      new URLSearchParams(
        window.location.search
      );

    if (
      query.get("payment") === "cancelled" ||
      query.get("payment") === "canceled"
    ) {
      message(
        "Checkout was closed. No payment is assumed. Resume with your existing account to check its checkout before making another payment.",
        "warning"
      );
    }

    startup.hidden = true;

    paint();
  }

  if (
    document.readyState === "loading"
  ) {
    document.addEventListener(
      "DOMContentLoaded",
      initialize,
      {
        once: true,
      }
    );
  } else {
    initialize();
  }
})();