/**
 * File 148 — assets/js/signup.js
 *
 * CARD LEO REWARDS
 * Production and Staging Member Registration
 *
 * Requires signup.html — File 147.
 */

(() => {
  "use strict";

  function initialize() {
    const $ = id => document.getElementById(id);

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
          "Update signup.html to File 147 before using this signup controller.";
      }

      return;
    }

    form.dataset.signupController = "v2";

    /* ================================================================
       API ROUTES
    ================================================================ */

    const API = Object.freeze({
      signup: "/api/signup",
      checkout: "/api/billing/create-checkout-session",
      scenarios: "/api/admin/testing-members",
    });

    /* ================================================================
       SUPPORTED STATES
    ================================================================ */

    const STATES = new Set(
      (
        "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY " +
        "LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND " +
        "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
      ).split(" ")
    );

    const UUID =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    /* ================================================================
       SIGNUP FIELDS
    ================================================================ */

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

    const testingFields = [
      "testingScenarioId",
      "testingSlotNumber",
      "testingMembershipType",
    ];

    const inactiveInTesting = [
      "email",
      "phone",
      "city",
      "interest",
      "goals",
      "billingConsent",
    ];

    /* ================================================================
       APPLICATION STATE
    ================================================================ */

    let busy = false;
    let frozen = null;
    let member = null;
    let resume = false;
    let completed = false;
    let leaving = false;
    let referralConflict = false;

    let testingReady = false;
    let testingToken = "";

    const reportedFields = new Set();

    const query = new URLSearchParams(
      window.location.search
    );

    const testing =
      window.location.hostname ===
        "card-leo-rewards-testing.vercel.app" ||
      query.get("testing") === "1";

    /* ================================================================
       GENERAL HELPERS
    ================================================================ */

    const clean = value =>
      typeof value === "string"
        ? value.trim()
        : "";

    const value = id =>
      $(id)?.value ?? "";

    class SignupFlowError extends Error {
      constructor(
        code,
        message,
        status = 0,
        fields = {}
      ) {
        super(message);

        this.code = code;
        this.status = status;
        this.fields = fields;
      }
    }

    const fail = (
      code,
      message,
      status = 0,
      fields = {}
    ) =>
      new SignupFlowError(
        code,
        message,
        status,
        fields
      );

    /* ================================================================
       RESUME CHECKOUT BUTTON
    ================================================================ */

    const resumeButton =
      document.createElement("button");

    resumeButton.id = "signupResumeButton";
    resumeButton.type = "button";

    resumeButton.className =
      "btn btn-secondary btn-full";

    form.parentElement.insertBefore(
      resumeButton,
      form
    );

    /* ================================================================
       MONTHLY BILLING DATE
    ================================================================ */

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

    /* ================================================================
       STATUS MESSAGES
    ================================================================ */

    function message(text, tone = "info") {
      status.textContent = text;

      status.className =
        `signup-status ${tone}`;

      status.dataset.status = tone;
    }

    /* ================================================================
       INLINE FIELD VALIDATION
    ================================================================ */

    function fieldId(id) {
      const aliases = {
        agreed: "agree",
        slotNumber: "testingSlotNumber",
        scenarioId: "testingScenarioId",
        membershipType: "testingMembershipType",
      };

      return Object.hasOwn(aliases, id)
        ? aliases[id]
        : id;
    }

    function showFieldError(id, text) {
      id = fieldId(id);

      const allowedFields = [
        ...editableIds,
        ...testingFields,
      ];

      if (
        !allowedFields.includes(id) ||
        !$(id) ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 300
      ) {
        return;
      }

      const field = $(id);

      field.setAttribute(
        "aria-invalid",
        "true"
      );

      field.removeAttribute(
        "data-field-valid"
      );

      const error = $(`${id}Error`);

      if (error) {
        error.textContent = text;
        error.hidden = false;
      }

      reportedFields.add(id);
    }

    function clearFieldError(id) {
      if (!reportedFields.delete(id)) {
        return;
      }

      const field = $(id);

      if (field?.validity?.customError) {
        return;
      }

      field?.removeAttribute(
        "aria-invalid"
      );

      const error = $(`${id}Error`);

      if (error) {
        error.textContent = "";
        error.hidden = true;
      }
    }

    function clearError() {
      summary.textContent = "";
      summary.hidden = true;

      for (const id of [...reportedFields]) {
        clearFieldError(id);
      }
    }

    function invalid(id, text) {
      showFieldError(id, text);

      throw fail(
        "VALIDATION_FAILED",
        text,
        400,
        { [id]: text }
      );
    }

    function report(
      error,
      stage = "validation"
    ) {
      const text =
        error instanceof SignupFlowError
          ? error.message
          : "Unable to complete this request. Keep the same account and try again.";

      const code =
        error instanceof SignupFlowError &&
        /^[A-Z][A-Z0-9_]{1,79}$/.test(error.code)
          ? error.code
          : "SIGNUP_REQUEST_FAILED";

      const http =
        Number.isInteger(error?.status) &&
        error.status >= 100 &&
        error.status <= 599
          ? ` · HTTP ${error.status}`
          : "";

      const step =
        stage === "signup"
          ? "Account creation"
          : stage === "checkout"
            ? "Regular Stripe checkout"
            : "Signup validation";

      const detail =
        `${text} (Reference: ${code}${http} · ${step})`;

      summary.textContent = detail;
      summary.hidden = false;

      for (const [id, text] of Object.entries(
        error?.fields || {}
      )) {
        showFieldError(id, text);
      }

      if (
        [
          "INVALID_REFERRAL_CODE",
          "REFERRAL_CONFLICT",
        ].includes(code)
      ) {
        showFieldError(
          "referralCode",
          text
        );
      }

      const first = [...reportedFields]
        .map(id => $(id))
        .find(field => field && !field.disabled);

      (first || summary).focus();

      first?.scrollIntoView?.({
        block: "center",
        behavior: "auto",
      });

      message(detail, "error");
    }

    /* ================================================================
       FORM STATE
    ================================================================ */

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
            ) ||
            (
              testing &&
              inactiveInTesting.includes(id)
            );
        }
      }

      submit.disabled =
        busy ||
        completed ||
        leaving ||
        referralConflict ||
        (testing && !testingReady);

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

      if (testing) {
        submit.textContent = busy
          ? "Creating test account…"
          : completed
            ? "Test account created"
            : frozen
              ? "Retry the same test account"
              : "Create Test Account";

        for (const id of testingFields) {
          if ($(id)) {
            $(id).disabled =
              locked ||
              !testingReady;
          }
        }
      }

      resumeButton.disabled =
        locked || testing;

      resumeButton.hidden = testing;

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

    /* ================================================================
       REFERRAL CODE NORMALIZATION
    ================================================================ */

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

        if (url.username || url.password) {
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

        const normalized = codes.map(
          item =>
            normalizeReferral(
              item,
              depth + 1
            )
        );

        if (new Set(normalized).size !== 1) {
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

      if (!/^[A-Za-z0-9._@-]{1,100}$/.test(code)) {
        throw fail(
          "INVALID_REFERRAL_CODE",
          "Enter the exact referral code or a valid invitation link.",
          400
        );
      }

      return code.toLowerCase();
    }

    /* ================================================================
       REFERRAL DISPLAY
    ================================================================ */

    function updateFounderLink(code) {
      const link = $("founderSignupLink");

      if (link) {
        link.href = code
          ? `/founders.html?ref=${encodeURIComponent(code)}`
          : "/founders.html";
      }
    }

    function showReferral(code) {
      const notice = $("referralNotice");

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
      const supplied = [
        "ref",
        "referral",
        "referral_code",
        "sponsor",
        "code",
      ]
        .flatMap(key => query.getAll(key))
        .filter(item => clean(item));

      if (!supplied.length) {
        showReferral("");
        return;
      }

      const codes = supplied.map(
        item => normalizeReferral(item)
      );

      if (new Set(codes).size !== 1) {
        throw fail(
          "REFERRAL_CONFLICT",
          "This URL contains different referral codes. Enter the correct code in the referral field before continuing.",
          400
        );
      }

      $("referralCode").value = codes[0];

      showReferral(codes[0]);
    }

    /* ================================================================
       REGULAR MEMBERSHIP VALIDATION
    ================================================================ */

    function payload() {
      const password = value("password");

      const email =
        clean(value("email")).toLowerCase();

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

      if (!$("agree").checked) {
        invalid(
          "agree",
          "You must accept the membership terms."
        );
      }

      if (!$("billingConsent").checked) {
        invalid(
          "billingConsent",
          "Accept the recurring membership billing acknowledgment."
        );
      }

      if (resume) {
        return {
          email,
          password,
        };
      }

      if (password !== value("confirmPassword")) {
        invalid(
          "confirmPassword",
          "Passwords must match."
        );
      }

      const firstName =
        clean(value("firstName"));

      const lastName =
        clean(value("lastName"));

      if (/\p{N}/u.test(firstName)) {
        invalid(
          "firstName",
          "First name cannot contain numbers."
        );
      }

      if (/\p{N}/u.test(lastName)) {
        invalid(
          "lastName",
          "Last name cannot contain numbers."
        );
      }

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

      const selected = value("state");

      if (!STATES.has(selected)) {
        invalid(
          "state",
          "Select your enrollment state."
        );
      }

      const phone = clean(value("phone"));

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

        city: clean(value("city")),
        state: selected,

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

        source: "cardleo_rewards_signup",
        signup_page: "/signup.html",
      };
    }

    /* ================================================================
       SERVER REQUESTS
    ================================================================ */

    async function post(
      path,
      body,
      token = ""
    ) {
      const controller = new AbortController();

      const timer = setTimeout(
        () => controller.abort(),
        25000
      );

      try {
        const response = await fetch(path, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",

          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",

            ...(token
              ? {
                  Authorization:
                    `Bearer ${token}`,
                }
              : {}),
          },

          body: JSON.stringify(body),
          signal: controller.signal,
        });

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
              "Enrollment or subscription history already exists. Sign in and use Billing to recover your membership.",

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
              "Open the signup page on the configured Card Leo Rewards website.",

            SIGNUP_SETUP_INCOMPLETE:
              "Signup setup is incomplete. Retry the same signup details before starting checkout.",

            RATE_LIMITED:
              "Too many requests. Wait before retrying the same request.",

            INVALID_TEST_SIGNUP:
              "Check the test account registration details.",

            TESTING_MEMBER_INPUT_INVALID:
              "Correct the highlighted test account fields.",

            TESTING_MEMBER_CONFLICT:
              "This slot conflicts with an existing test account. Review the scenario.",

            TESTING_REFERRAL_NOT_FOUND:
              "Use a valid referral code from this scenario.",

            ADMIN_LOGIN_REQUIRED:
              "Sign in to the testing administrator account and reload this page.",
          };

          const fields = {};

          if (
            [
              "SIGNUP_VALIDATION_FAILED",
              "TESTING_MEMBER_INPUT_INVALID",
              "INVALID_TEST_SIGNUP",
            ].includes(code) &&
            data?.details &&
            typeof data.details === "object" &&
            !Array.isArray(data.details)
          ) {
            for (const [id, text] of Object.entries(
              data.details
            )) {
              if (
                [
                  ...editableIds,
                  ...testingFields,
                ].includes(fieldId(id)) &&
                typeof text === "string" &&
                text.length <= 300
              ) {
                fields[id] = text;
              }
            }
          }

          const messageForField = {
            INVALID_REFERRAL_CODE:
              "referralCode",

            REFERRAL_SPONSOR_NOT_ELIGIBLE:
              "referralCode",

            SIGNUP_ALREADY_EXISTS:
              "email",

            TESTING_REFERRAL_NOT_FOUND:
              "referralCode",

            TESTING_MEMBER_CONFLICT:
              "testingSlotNumber",
          };

          if (Object.hasOwn(messageForField, code)) {
            fields[messageForField[code]] =
              messages[code];
          }

          throw fail(
            code,

            Object.hasOwn(messages, code)
              ? messages[code]
              : "This request needs retry or support review. Keep the same account and do not start another payment.",

            response.status,

            fields
          );
        }

        return data;
      } catch (error) {
        if (error instanceof SignupFlowError) {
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

    /* ================================================================
       VERIFY REGULAR SIGNUP RESPONSE
    ================================================================ */

    function validateSignup(response) {
      const data = response?.data;

      if (
        !data ||
        !UUID.test(data.id || "") ||
        data.email?.toLowerCase() !==
          frozen.email ||
        data.signupComplete !== true ||
        data.requestedMembershipType !== "regular" ||
        data.enrollmentState !== frozen.state ||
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

    /* ================================================================
       VERIFY STRIPE CHECKOUT
    ================================================================ */

    function verifiedCheckout(response) {
      const sessionId =
        response?.session_id ||
        response?.sessionId;

      if (
        !UUID.test(response?.signup_id || "") ||
        !/^cs_[A-Za-z0-9_]+$/.test(sessionId || "") ||
        (
          member &&
          member.id !== response.signup_id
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
        response.provisioning?.activatedAtCheckout !== false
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

    /* ================================================================
       DISPLAY FIRST BILLING DATE
    ================================================================ */

    function displayBillingDate(response) {
      const date =
        response.first_monthly_charge_date;

      if (
        typeof date !== "string" ||
        !/^\d{4}-\d{2}-10$/.test(date) ||
        !Number.isFinite(
          Date.parse(`${date}T12:00:00Z`)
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

    /* ================================================================
       TESTING ADMINISTRATOR SESSION
    ================================================================ */

    function adminToken() {
      for (const name of [
        "sessionStorage",
        "localStorage",
      ]) {
        try {
          const token = window[name].getItem(
            "cardleo_admin_access_token"
          );

          if (
            typeof token === "string" &&
            token.length > 0 &&
            token.length <= 10000 &&
            !/[\s,]/.test(token)
          ) {
            return token;
          }
        } catch {
          // Browser storage may be unavailable.
        }
      }

      return "";
    }

    /* ================================================================
       INITIALIZE STAGING SIGNUP
    ================================================================ */

    async function initializeTesting() {
      const panel = $("testingSignupPanel");

      if (
        !panel ||
        !$("testingScenarioId") ||
        !$("testingSlotNumber") ||
        !$("testingMembershipType")
      ) {
        throw fail(
          "TESTING_SIGNUP_UI_REQUIRED",
          "Update signup.html to File 147."
        );
      }

      testingToken = adminToken();

      if (!testingToken) {
        throw fail(
          "ADMIN_LOGIN_REQUIRED",
          "Sign in as a testing administrator, then return to this signup page."
        );
      }

      const controller = new AbortController();

      const timer = setTimeout(
        () => controller.abort(),
        10000
      );

      try {
        const response = await fetch(
          API.scenarios,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",

            headers: {
              Accept: "application/json",
              Authorization:
                `Bearer ${testingToken}`,
            },

            signal: controller.signal,
          }
        );

        const data = await response.json();

        if (
          !response.ok ||
          data?.success !== true ||
          data.simulated !== true ||
          !Array.isArray(data.scenarios) ||
          adminToken() !== testingToken
        ) {
          throw fail(
            "TESTING_VERIFICATION_REQUIRED",
            "Use an authorized administrator session on the verified staging site."
          );
        }

        const select = $("testingScenarioId");

        for (const scenario of data.scenarios) {
          if (
            scenario?.status !== "active" ||
            !UUID.test(scenario.id || "") ||
            typeof scenario.name !== "string"
          ) {
            continue;
          }

          const option =
            document.createElement("option");

          option.value = scenario.id;
          option.textContent = scenario.name;

          select.appendChild(option);
        }

        const requested = query.get("scenarioId");

        if (
          requested &&
          data.scenarios.some(
            row =>
              row.id === requested &&
              row.status === "active"
          )
        ) {
          select.value = requested;
        }

        panel.hidden = false;
        panel.disabled = false;

        for (const id of inactiveInTesting) {
          const input = $(id);

          input.disabled = true;

          const row = input.closest(
            ".form-row, .checkbox-row"
          );

          if (row) {
            row.hidden = true;
          }
        }

        $("paymentBox").hidden = true;
        $("signup-billing-help").hidden = true;

        $("password").minLength = 16;
        $("confirmPassword").minLength = 16;

        const hint =
          $("password")
            .parentElement
            .querySelector(".password-hint");

        if (hint) {
          hint.textContent =
            "Use 16–128 characters, upper and lowercase letters and a number, with no spaces.";
        }

        const consent =
          $("agree")
            .closest("label")
            ?.querySelector("span");

        if (consent) {
          consent.textContent =
            "I confirm that this registration creates an isolated synthetic test account.";
        }

        const intro = document.querySelector(
          ".signup-card-head p:last-child"
        );

        if (intro) {
          intro.textContent =
            "Create a simulated member in the selected scenario. Use the Testing Center to simulate payments.";
        }

        testingReady = true;

        message(
          "Verified staging. Select a scenario, member slot and test credentials."
        );
      } finally {
        clearTimeout(timer);
      }
    }

    /* ================================================================
       TEST ACCOUNT VALIDATION
    ================================================================ */

    function testingPayload() {
      const scenarioId =
        value("testingScenarioId");

      const slotNumber =
        Number(value("testingSlotNumber"));

      const firstName =
        clean(value("firstName"));

      const lastName =
        clean(value("lastName"));

      const password =
        value("password");

      const state =
        value("state");

      const membershipType =
        value("testingMembershipType");

      if (!UUID.test(scenarioId)) {
        invalid(
          "testingScenarioId",
          "Select an active scenario."
        );
      }

      if (
        !Number.isInteger(slotNumber) ||
        slotNumber < 1 ||
        slotNumber > 500
      ) {
        invalid(
          "testingSlotNumber",
          "Choose a slot between 1 and 500."
        );
      }

      for (const [id, name] of [
        ["firstName", firstName],
        ["lastName", lastName],
      ]) {
        if (/\p{N}/u.test(name)) {
          invalid(
            id,
            "Names cannot contain numbers."
          );
        }

        if (
          name.length < 2 ||
          name.length > 80
        ) {
          invalid(
            id,
            "Enter a name between 2 and 80 characters."
          );
        }
      }

      if (!STATES.has(state)) {
        invalid(
          "state",
          "Select a valid enrollment state."
        );
      }

      if (
        !["regular", "founder"].includes(
          membershipType
        )
      ) {
        invalid(
          "testingMembershipType",
          "Choose a test membership."
        );
      }

      if (
        password.length < 16 ||
        password.length > 128 ||
        !/[A-Z]/.test(password) ||
        !/[a-z]/.test(password) ||
        !/[0-9]/.test(password) ||
        /\s/.test(password)
      ) {
        invalid(
          "password",
          "Use 16–128 characters, uppercase and lowercase letters and a number, with no spaces."
        );
      }

      if (value("confirmPassword") !== password) {
        invalid(
          "confirmPassword",
          "Passwords do not match."
        );
      }

      if (!$("agree").checked) {
        invalid(
          "agree",
          "Confirm the test registration."
        );
      }

      const referralCode =
        normalizeReferral(
          value("referralCode")
        );

      return {
        action: "create_test_member",

        scenarioId,

        member: {
          slotNumber,
          firstName,
          lastName,
          state,
          membershipType,
          password,
        },

        ...(referralCode
          ? { referralCode }
          : {}),
      };
    }

    /* ================================================================
       CREATE TEST MEMBER
    ================================================================ */

    async function submitTesting() {
      if (
        !testingReady ||
        adminToken() !== testingToken
      ) {
        throw fail(
          "ADMIN_LOGIN_REQUIRED",
          "Your administrator session changed. Reload and sign in again."
        );
      }

      if (!frozen) {
        frozen = testingPayload();
      }

      const response = await post(
        API.signup,
        frozen,
        testingToken
      );

      const data = response?.data;

      if (
        !data ||
        data.simulated !== true ||
        data.signupComplete !== true ||
        data.paymentVerified !== false ||
        !UUID.test(data.id || "") ||
        data.scenarioId !== frozen.scenarioId ||
        data.slotNumber !== frozen.member.slotNumber ||
        data.membershipType !== frozen.member.membershipType ||
        data.email !== `member-${data.id}@cardleo-test.invalid` ||
        (
          frozen.referralCode &&
          data.referralLinked !== true
        )
      ) {
        throw fail(
          "TESTING_SIGNUP_NOT_CONFIRMED",
          "Test signup could not be confirmed. Retry the same details."
        );
      }

      completed = true;
      frozen = null;

      $("password").value = "";
      $("confirmPassword").value = "";

      $("testingCredentialNotice").textContent =
        `Test account created. Sign-in email: ${data.email}. ` +
        `Referral code: ${data.referralCode || "Unavailable"}. ` +
        "Save the email and use your chosen password.";

      message(
        "Test account created. Return to the Testing Center to simulate payments.",
        "success"
      );
    }

    /* ================================================================
       HANDLE SIGNUP SUBMISSION
    ================================================================ */

    async function handleSubmit(event) {
      event.preventDefault();

      if (
        busy ||
        completed ||
        leaving ||
        referralConflict ||
        (testing && !testingReady)
      ) {
        return;
      }

      clearError();

      if (clean(value("website"))) {
        message(
          "Unable to submit this form.",
          "error"
        );

        return;
      }

      if (!frozen) {
        if (!form.reportValidity()) {
          return;
        }

        try {
          frozen = testing
            ? testingPayload()
            : payload();
        } catch (error) {
          report(error);
          return;
        }
      }

      busy = true;

      paint();

      let stage = testing
        ? "signup"
        : "checkout";

      try {
        if (testing) {
          await submitTesting();
          return;
        }

        /* Create regular pending member. */

        if (!resume && !member) {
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

        /* Create regular secure checkout. */

        stage = "checkout";

        message(
          "Step 2 of 2: Verifying your account and preparing secure Stripe checkout…"
        );

        const response = await post(
          API.checkout,
          {
            ...(member
              ? { signup_id: member.id }
              : {}),

            email: frozen.email,
            password: frozen.password,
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
         * Allow edits after confirmed input rejection.
         * Retain the submitted snapshot after uncertain requests.
         */

        if (
          stage === "signup" &&
          [
            "SIGNUP_VALIDATION_FAILED",
            "INVALID_REFERRAL_CODE",
            "REFERRAL_SPONSOR_NOT_ELIGIBLE",
            "SIGNUP_ALREADY_EXISTS",
            "INVALID_TEST_SIGNUP",
            "TESTING_MEMBER_INPUT_INVALID",
            "TESTING_MEMBER_CONFLICT",
            "TESTING_REFERRAL_NOT_FOUND",
          ].includes(error.code)
        ) {
          frozen = null;
        }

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

        const first = [...reportedFields]
          .map(id => $(id))
          .find(
            field =>
              field &&
              !field.disabled
          );

        if (first) {
          first.focus();

          first.scrollIntoView?.({
            block: "center",
            behavior: "auto",
          });
        }
      }
    }

    /* ================================================================
       RESUME CHECKOUT EVENT
    ================================================================ */

    resumeButton.addEventListener(
      "click",
      () => {
        if (
          testing ||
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

    /* ================================================================
       REFERRAL INPUT EVENT
    ================================================================ */

    $("referralCode").addEventListener(
      "input",
      () => {
        if (frozen || busy) {
          return;
        }

        referralConflict = false;

        clearFieldError("referralCode");

        summary.textContent = "";
        summary.hidden = true;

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

    /* ================================================================
       CLEAR FIELD ERRORS AS USERS EDIT
    ================================================================ */

    for (const id of [
      ...editableIds,
      ...testingFields,
    ]) {
      if (id !== "referralCode") {
        $(id)?.addEventListener(
          "input",
          () => {
            if (!busy && !frozen) {
              clearFieldError(id);
            }
          }
        );
      }
    }

    /* ================================================================
       FORM SUBMISSION EVENT
    ================================================================ */

    form.addEventListener(
      "submit",
      handleSubmit
    );

    /* ================================================================
       REMOVE PASSWORDS WHEN LEAVING
    ================================================================ */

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

    /* ================================================================
       INITIAL REFERRAL SETUP
    ================================================================ */

    try {
      setupReferral();
    } catch (error) {
      referralConflict = true;

      report(error);
    }

    /* ================================================================
       CANCELED CHECKOUT RECOVERY
    ================================================================ */

    if (
      !testing &&
      (
        query.get("payment") === "cancelled" ||
        query.get("payment") === "canceled"
      )
    ) {
      message(
        "Checkout was closed. No payment is assumed. Resume with your existing account to check its checkout before making another payment.",
        "warning"
      );
    }

    /* ================================================================
       START APPLICATION
    ================================================================ */

    if (testing) {
      paint();

      initializeTesting()
        .catch(error => {
          report(error, "signup");
        })
        .finally(() => {
          startup.hidden = true;
          paint();
        });
    } else {
      startup.hidden = true;

      paint();
    }
  }

  /* ================================================================
     DOCUMENT INITIALIZATION
  ================================================================ */

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      initialize,
      { once: true }
    );
  } else {
    initialize();
  }
})();