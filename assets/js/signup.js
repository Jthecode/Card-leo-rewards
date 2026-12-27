// Card Leo Rewards | assets/js/signup.js

(() => {
  "use strict";

  function init() {
    const $ = id => document.getElementById(id);

    const form = $("signupForm");
    const button = $("signupSubmitButton");

    if (!form || !button || form.dataset.signupController) return;

    form.dataset.signupController = "v2";

    button.disabled = true;

    const status = $("signupStatus");
    const summary = $("signupErrorSummary");
    const help = $("signup-billing-help");

    const consent = $("billingConsent")
      ?.closest("label")
      ?.querySelector("span");

    const query = new URLSearchParams(location.search);

    const testing =
      location.hostname === "card-leo-rewards-testing.vercel.app" ||
      query.get("testing") === "1";

    const signup = "/api/signup";

    const checkout =
      "/api/billing/create-checkout-session";

    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const states = new Set(
      (
        "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO " +
        "MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
      ).split(" ")
    );

    const raw = key => $(key)?.value ?? "";

    const val = key => raw(key).trim();

    const testFields = [
      "testingScenarioId",
      "testingSlotNumber",
      "testingMembershipType"
    ];

    const regular = [
      "email",
      "phone",
      "city",
      "addressLine1",
      "addressLine2",
      "postalCode",
      "interest",
      "goals",
      "billingConsent"
    ];

    const fields = [
      ...regular,
      ...testFields,
      "firstName",
      "lastName",
      "state",
      "password",
      "confirmPassword",
      "agree",
      "referralName",
      "referralCode"
    ];

    let busy = false;
    let done = false;
    let ready = false;
    let conflict = false;

    let pending = null;
    let member = null;
    let token = "";

    const errors = new Set();

    /* ======================================================
       STATUS MESSAGES
    ====================================================== */

    function message(value, tone = "info") {
      status.textContent = value;

      status.className = "signup-status " + tone;

      status.dataset.status = tone;
    }

    function fail(code, message, details = {}) {
      throw Object.assign(
        new Error(message),
        {
          code,
          details,
          signupError: true
        }
      );
    }

    function invalid(key, message) {
      fail(
        "VALIDATION_FAILED",
        message,
        {
          [key]: message
        }
      );
    }

    /* ======================================================
       CLEAR FIELD ERRORS
    ====================================================== */

    function clear(key) {
      if (!errors.delete(key)) return;

      if ($(key)?.validity?.customError) return;

      $(key)?.removeAttribute("aria-invalid");

      const el = $(key + "Error");

      if (el) {
        el.hidden = true;
        el.textContent = "";
      }
    }

    /* ======================================================
       DISPLAY ERRORS
    ====================================================== */

    function report(error) {
      const safe = error?.signupError === true;

      const msg = safe
        ? error.message
        : "Unable to confirm the request. Retry with the same details.";

      summary.textContent =
        msg + (safe ? " (" + error.code + ")" : "");

      summary.hidden = false;

      const aliases = new Map([
        ["agreed", "agree"],
        ["slotNumber", "testingSlotNumber"],
        ["scenarioId", "testingScenarioId"],
        ["membershipType", "testingMembershipType"]
      ]);

      for (const [name, value] of Object.entries(
        safe ? error.details || {} : {}
      )) {
        const key = aliases.get(name) || name;

        if (
          !fields.includes(key) ||
          !$(key) ||
          typeof value !== "string"
        ) {
          continue;
        }

        errors.add(key);

        $(key).setAttribute(
          "aria-invalid",
          "true"
        );

        $(key).removeAttribute(
          "data-field-valid"
        );

        const el = $(key + "Error");

        if (el) {
          el.hidden = false;
          el.textContent = value.slice(0, 300);
        }
      }

      message("", "error");

      (
        [...errors]
          .map($)
          .find(el => el && !el.disabled) ||
        summary
      ).focus();
    }

    /* ======================================================
       FORM STATE AND BUTTONS
    ====================================================== */

    function paint() {
      const locked = busy || done || !!pending;

      for (const key of fields) {
        if ($(key)) {
          $(key).disabled =
            locked ||
            (testing && regular.includes(key)) ||
            (
              testFields.includes(key) &&
              (!testing || !ready)
            );
        }
      }

      button.disabled =
        !ready ||
        busy ||
        done ||
        conflict;

      button.textContent = busy
        ? "Please wait…"
        : done
          ? testing
            ? "Test account created"
            : "Payment verification pending"
          : pending
            ? member
              ? "Retry secure checkout"
              : "Retry the same signup"
            : testing
              ? "Create test account"
              : "Continue to secure checkout · $45";

      form.setAttribute(
        "aria-busy",
        String(busy)
      );

      form.classList.toggle(
        "is-submitting",
        busy
      );
    }

    /* ======================================================
       ADDRESS FIELD CREATION
    ====================================================== */

    function addressField(
      key,
      title,
      autocomplete,
      max,
      anchor,
      after = false
    ) {
      let input = $(key);

      if (!input) {
        const row =
          document.createElement("div");

        row.className = "form-row full";

        const label =
          document.createElement("label");

        label.htmlFor = key;
        label.textContent = title;

        input =
          document.createElement("input");

        input.type = "text";
        input.id = input.name = key;

        const error =
          document.createElement("p");

        error.id = key + "Error";

        error.className = "field-error";

        error.dataset.fieldErrorFor = key;

        error.hidden = true;

        input.setAttribute(
          "aria-describedby",
          error.id
        );

        row.append(
          label,
          input,
          error
        );

        if (after) {
          anchor.after(row);
        } else {
          anchor.before(row);
        }
      }

      input.autocomplete = autocomplete;

      input.maxLength = max;

      input.required =
        key !== "addressLine2";
    }

    /* ======================================================
       REGULAR MEMBERSHIP SETUP

       $25 ONE-TIME ACTIVATION
       $20 FIRST MONTH
       $45 TOTAL TODAY
       $20 MONTHLY BEGINNING NEXT MONTH
    ====================================================== */

    function setupRegular() {
      const city =
        $("city").closest(".form-row") ||
        $("city");

      const state =
        $("state").closest(".form-row") ||
        $("state");

      addressField(
        "addressLine1",
        "Street address",
        "address-line1",
        160,
        city
      );

      addressField(
        "addressLine2",
        "Apartment or suite (optional)",
        "address-line2",
        100,
        city
      );

      addressField(
        "postalCode",
        "ZIP code",
        "postal-code",
        10,
        state,
        true
      );

      $("postalCode").pattern =
        "[0-9]{5}(-[0-9]{4})?";

      $("postalCode").placeholder =
        "12345 or 12345-6789";

      for (const key of [
        "phone",
        "city",
        "state",
        "agree",
        "billingConsent"
      ]) {
        $(key).required = true;
      }

      $("paymentBox")?.remove();

      $("billingConsent").checked = false;

      help.hidden = false;

      help.textContent =
        "Due today: $45 ($25 one-time activation + $20 for your first month).";

      consent.textContent =
        "I authorize $45 today and $20 monthly on the 10th, starting the month after payment, until canceled.";
    }

    /* ======================================================
       REFERRAL MANAGEMENT
    ====================================================== */

    const refKeys = [
      "ref",
      "referral",
      "referral_code",
      "sponsor",
      "code"
    ];

    function fromQuery(params, depth = 0) {
      const codes = refKeys
        .flatMap(k => params.getAll(k))
        .filter(v => v.trim())
        .map(v => referral(v, depth));

      if (new Set(codes).size > 1) {
        invalid(
          "referralCode",
          "Conflicting invitations. Enter the correct referral code."
        );
      }

      return codes[0] || "";
    }

    function referral(value, depth = 0) {
      const input = value.trim();

      if (!input) return "";

      if (
        depth > 3 ||
        input.length > 2048
      ) {
        invalid(
          "referralCode",
          "Enter a valid referral code."
        );
      }

      if (/^https?:\/\//i.test(input)) {
        let url;

        try {
          url = new URL(input);
        } catch {
          invalid(
            "referralCode",
            "Invalid invitation link."
          );
        }

        if (url.username || url.password) {
          invalid(
            "referralCode",
            "Remove credentials from the invitation link."
          );
        }

        const code = fromQuery(
          url.searchParams,
          depth + 1
        );

        if (!code) {
          invalid(
            "referralCode",
            "This invitation has no referral code."
          );
        }

        return code;
      }

      const code = input.replace(
        /^(ref|referral|referral_code|sponsor|code)=/i,
        ""
      );

      if (
        !/^[A-Za-z0-9._@-]{1,100}$/.test(code)
      ) {
        invalid(
          "referralCode",
          "Enter a valid code or invitation link."
        );
      }

      return code.toLowerCase();
    }

    function showReferral(code) {
      const link = $("founderSignupLink");

      if (link) {
        link.href =
          "/founders.html" +
          (
            code
              ? "?ref=" + encodeURIComponent(code)
              : ""
          );
      }

      const notice = $("referralNotice");

      if (notice) {
        notice.textContent = code
          ? "Your sponsor will be verified during signup."
          : "";

        notice.classList.toggle(
          "show",
          !!code
        );
      }
    }

    /* ======================================================
       SIGNUP VALIDATION
    ====================================================== */

    function payload() {
      const firstName = val("firstName");
      const lastName = val("lastName");

      for (const key of [
        "firstName",
        "lastName"
      ]) {
        const name = val(key);

        if (
          name.length < 2 ||
          name.length > 80 ||
          /[\p{N}\x00-\x1f\x7f]/u.test(name)
        ) {
          invalid(
            key,
            "Enter 2–80 characters without numbers."
          );
        }
      }

      const state = val("state");

      const password = raw("password");

      if (!states.has(state)) {
        invalid(
          "state",
          "Choose your enrollment state."
        );
      }

      if (
        password.length < (testing ? 16 : 8) ||
        password.length > 128
      ) {
        invalid(
          "password",
          testing
            ? "Use 16–128 characters."
            : "Use 8–128 characters."
        );
      }

      if (
        password !== raw("confirmPassword")
      ) {
        invalid(
          "confirmPassword",
          "Passwords must match."
        );
      }

      if (!$("agree").checked) {
        invalid(
          "agree",
          "Please accept the terms."
        );
      }

      const referralCode =
        referral(val("referralCode"));

      showReferral(referralCode);

      /* ====================================================
         AUTHORIZED TESTING ACCOUNTS
      ==================================================== */

      if (testing) {
        const scenarioId =
          val("testingScenarioId");

        const slotNumber =
          Number(val("testingSlotNumber"));

        const membershipType =
          val("testingMembershipType");

        if (!uuid.test(scenarioId)) {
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
            "Choose a slot from 1 to 500."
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
          !/[A-Z]/.test(password) ||
          !/[a-z]/.test(password) ||
          !/\d/.test(password) ||
          /\s/.test(password)
        ) {
          invalid(
            "password",
            "Include uppercase, lowercase and a number, with no spaces."
          );
        }

        return {
          action: "create_test_member",

          scenarioId,

          member: {
            slotNumber,
            firstName,
            lastName,
            state,
            membershipType,
            password
          },

          ...(referralCode
            ? { referralCode }
            : {})
        };
      }

      /* ====================================================
         REGULAR MEMBER INFORMATION
      ==================================================== */

      const email =
        val("email").toLowerCase();

      const phone = val("phone");

      const city = val("city");

      const addressLine1 =
        val("addressLine1");

      const addressLine2 =
        val("addressLine2");

      const postalCode =
        val("postalCode");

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
        !/^\+?[\d\s().-]+$/.test(phone) ||
        !/^\d{10,15}$/.test(
          phone.replace(/\D/g, "")
        )
      ) {
        invalid(
          "phone",
          "Enter a valid phone number."
        );
      }

      if (
        !city ||
        city.length > 80 ||
        !/\p{L}/u.test(city) ||
        /[\x00-\x1f\x7f]/.test(city)
      ) {
        invalid(
          "city",
          "Enter a valid city."
        );
      }

      if (
        !addressLine1 ||
        addressLine1.length > 160 ||
        /[\x00-\x1f\x7f]/.test(addressLine1)
      ) {
        invalid(
          "addressLine1",
          "Enter your street address."
        );
      }

      if (
        addressLine2.length > 100 ||
        /[\x00-\x1f\x7f]/.test(addressLine2)
      ) {
        invalid(
          "addressLine2",
          "Check the apartment or suite."
        );
      }

      if (
        !/^\d{5}(-\d{4})?$/.test(postalCode)
      ) {
        invalid(
          "postalCode",
          "Enter a ZIP code or ZIP+4."
        );
      }

      if (!$("billingConsent").checked) {
        invalid(
          "billingConsent",
          "Confirm the initial and recurring charges."
        );
      }

      /* ====================================================
         SERVER SIGNUP PAYLOAD
      ==================================================== */

      return {
        membershipType: "regular",

        firstName,
        lastName,
        email,
        phone,

        city,
        state,
        addressLine1,
        addressLine2,
        postalCode,

        password,

        confirmPassword:
          raw("confirmPassword"),

        referralCode,

        referralName:
          val("referralName"),

        interest:
          val("interest"),

        goals:
          val("goals"),

        agreed: true,

        billingConsent: true,

        source: "cardleo_rewards_signup",

        signup_page: "/signup.html"
      };
    }

    /* ======================================================
       API REQUEST HANDLER
    ====================================================== */

    async function request(
      path,
      body,
      bearer = ""
    ) {
      const controller =
        new AbortController();

      const timer = setTimeout(
        () => controller.abort(),
        body ? 25000 : 10000
      );

      try {
        const response = await fetch(path, {
          method: body ? "POST" : "GET",

          credentials: "same-origin",

          cache: "no-store",

          redirect: "error",

          signal: controller.signal,

          headers: {
            Accept: "application/json",

            ...(body
              ? {
                  "Content-Type":
                    "application/json"
                }
              : {}),

            ...(bearer
              ? {
                  Authorization:
                    "Bearer " + bearer
                }
              : {})
          },

          body: body
            ? JSON.stringify(body)
            : undefined
        });

        const result = await response.json();

        if (
          !response.ok ||
          result?.success !== true ||
          result.ok === false
        ) {
          const code =
            /^[A-Z][A-Z0-9_]{1,79}$/.test(
              result?.code || ""
            )
              ? result.code
              : "HTTP_" + response.status;

          const messages = {
            SIGNUP_ALREADY_EXISTS:
              "This email already has an account. Use Member Login.",

            SIGNUP_VALIDATION_FAILED:
              "Check the highlighted fields.",

            INVALID_REFERRAL_CODE:
              "Check the referral code with your sponsor.",

            REFERRAL_SPONSOR_NOT_ELIGIBLE:
              "This sponsor cannot currently recruit members.",

            SIGNUP_REFERRAL_SETUP_INCOMPLETE:
              "Account saved. Retry the same signup to finish linking your referral.",

            MEMBER_LOGIN_REQUIRED:
              "Check your account credentials and sign out of any other account.",

            CHECKOUT_IDENTITY_MISMATCH:
              "Sign out of the other account, then retry checkout.",

            FOUNDER_CHECKOUT_REQUIRED:
              "Use Founder checkout for this account.",

            FOUNDER_EXEMPT_FROM_REGULAR_FEES:
              "Lifetime Founders do not pay regular membership fees.",

            MEMBERSHIP_BILLING_ACTION_REQUIRED:
              "Use Member Login and open Billing for this account.",

            EXISTING_SUBSCRIPTION_REQUIRES_ACTION:
              "A subscription exists. Open Billing in your portal.",

            CHECKOUT_MONTH_ROLLOVER:
              "Retry checkout after midnight Eastern for the correct renewal date.",

            REGULAR_CHECKOUT_RECONCILIATION_REQUIRED:
              "Contact support about your previous checkout before paying.",

            STRIPE_PRICE_NOT_CONFIGURED:
              "Membership pricing needs configuration. Contact support.",

            MEMBERSHIP_PRICE_MISMATCH:
              "Checkout pricing needs review. Contact support.",

            RATE_LIMITED:
              "Please wait before trying again.",

            ADMIN_LOGIN_REQUIRED:
              "Sign in as a testing administrator and reload.",

            TESTING_MEMBER_CONFLICT:
              "This test slot is already in use."
          };

          const msg = Object.hasOwn(
            messages,
            code
          )
            ? messages[code]
            : "The request could not be confirmed. Retry the same details or contact support.";

          const details = [
            "SIGNUP_VALIDATION_FAILED",
            "INVALID_TEST_SIGNUP",
            "TESTING_MEMBER_INPUT_INVALID"
          ].includes(code)
            ? result?.details
            : {};

          if (
            [
              "INVALID_REFERRAL_CODE",
              "REFERRAL_SPONSOR_NOT_ELIGIBLE",
              "TESTING_REFERRAL_NOT_FOUND"
            ].includes(code)
          ) {
            invalid(
              "referralCode",
              msg
            );
          }

          fail(
            code,
            msg,
            details
          );
        }

        return result;
      } finally {
        clearTimeout(timer);
      }
    }

    /* ======================================================
       VERIFY SIGNUP RESPONSE

       INITIAL CHARGE = 4500 CENTS
       ACTIVATION     = 2500 CENTS
       FIRST MONTH    = 2000 CENTS
       RECURRING      = 2000 CENTS
    ====================================================== */

    function verifySignup(result) {
      const d = result.data;

      const p = d?.pricing;

      const c = d?.charges;

      if (
        !uuid.test(d?.id || "") ||

        d.email?.toLowerCase() !==
          pending.email ||

        d.signupComplete !== true ||

        d.requestedMembershipType !==
          "regular" ||

        d.enrollmentState !==
          pending.state ||

        d.paymentVerified !== false ||

        (
          pending.referralCode &&
          d.referralLinked !== true
        ) ||

        d.checkoutEndpoint !== checkout ||

        c?.initialChargeCents !== 4500 ||

        c.monthlyChargeCents !== 2000 ||

        c.recurringSubscriptionRequired !== true ||

        p?.currency !== "usd" ||

        p.enrollmentCents !== 2500 ||

        p.firstMonthCents !== 2000 ||

        p.initialChargeCents !== 4500 ||

        p.recurringMonthlyCents !== 2000 ||

        p.monthlyBillingDay !== 10
      ) {
        fail(
          "SIGNUP_NOT_CONFIRMED",
          "Account or pricing could not be confirmed. Retry the same signup."
        );
      }

      return d.id;
    }

    /* ======================================================
       NEXT BILLING DATE

       ALWAYS THE 10TH OF THE FOLLOWING
       CALENDAR MONTH USING EASTERN TIME
    ====================================================== */

    function nextRenewal(now) {
      const parts =
        new Intl.DateTimeFormat(
          "en-US",
          {
            timeZone: "America/New_York",
            year: "numeric",
            month: "numeric"
          }
        ).formatToParts(now);

      const part = type =>
        Number(
          parts.find(
            p => p.type === type
          ).value
        );

      return new Date(
        Date.UTC(
          part("year"),
          part("month"),
          10
        )
      )
        .toISOString()
        .slice(0, 10);
    }

    /* ======================================================
       VERIFY STRIPE CHECKOUT
    ====================================================== */

    function verifyCheckout(d, started) {
      const p = d.pricing;

      const session =
        d.session_id || d.sessionId;

      if (
        d.signup_id !== member ||

        !/^cs_[A-Za-z0-9_]+$/.test(
          session || ""
        ) ||

        (
          d.sessionId &&
          d.sessionId !== session
        ) ||

        p?.activationFee !== 25 ||

        p.firstMonth !== 20 ||

        p.totalDueToday !== 45 ||

        p.monthlyFee !== 20 ||

        p.billingDay !== 10 ||

        p.currency !== "USD" ||

        d.provisioning?.activatedAtCheckout !== false
      ) {
        fail(
          "CHECKOUT_NOT_VERIFIED",
          "The account or $45 checkout could not be verified."
        );
      }

      const urls = [
        d.checkout_url,
        d.checkoutUrl,
        d.url
      ].filter(v => v != null);

      if (
        d.paymentVerificationPending === true &&
        !urls.length
      ) {
        return null;
      }

      if (
        d.paymentVerificationPending !== false ||

        d.first_monthly_charge_date !==
          nextRenewal(started) ||

        d.first_monthly_charge_date !==
          nextRenewal(new Date())
      ) {
        fail(
          "BILLING_DATE_MISMATCH",
          "Confirm your device date and retry checkout. Contact support if this continues."
        );
      }

      let url;

      try {
        url = new URL(urls[0]);
      } catch {
        fail(
          "INVALID_CHECKOUT_URL",
          "No valid Stripe link was returned."
        );
      }

      if (
        new Set(urls).size !== 1 ||

        url.origin !==
          "https://checkout.stripe.com" ||

        url.username ||

        url.password
      ) {
        fail(
          "INVALID_CHECKOUT_URL",
          "The Stripe destination could not be verified."
        );
      }

      return url.href;
    }

    /* ======================================================
       ADMINISTRATIVE TESTING AUTHENTICATION
    ====================================================== */

    function adminToken() {
      for (const store of [
        "sessionStorage",
        "localStorage"
      ]) {
        try {
          const t =
            window[store].getItem(
              "cardleo_admin_access_token"
            );

          if (
            t &&
            t.length <= 10000 &&
            !/[\s,]/.test(t)
          ) {
            return t;
          }
        } catch {}
      }

      return "";
    }

    /* ======================================================
       TESTING ENVIRONMENT SETUP
    ====================================================== */

    async function setupTesting() {
      const panel =
        $("testingSignupPanel");

      if (
        !panel ||
        !$("testingCredentialNotice") ||
        !testFields.every($)
      ) {
        fail(
          "TESTING_SIGNUP_UI_REQUIRED",
          "Testing controls are missing."
        );
      }

      token = adminToken();

      if (!token) {
        fail(
          "ADMIN_LOGIN_REQUIRED",
          "Sign in as a testing administrator first."
        );
      }

      const data = await request(
        "/api/admin/testing-members",
        null,
        token
      );

      if (
        data.simulated !== true ||

        !Array.isArray(data.scenarios) ||

        token !== adminToken()
      ) {
        fail(
          "TESTING_VERIFICATION_REQUIRED",
          "Use an authorized staging account."
        );
      }

      const select =
        $("testingScenarioId");

      for (const item of data.scenarios) {
        if (
          item?.status !== "active" ||
          !uuid.test(item.id) ||
          typeof item.name !== "string"
        ) {
          continue;
        }

        const option =
          document.createElement("option");

        option.value = item.id;

        option.textContent = item.name;

        select.appendChild(option);

        if (
          query.get("scenarioId") === item.id
        ) {
          select.value = item.id;
        }
      }

      panel.hidden = false;

      panel.disabled = false;

      for (const key of regular) {
        const row =
          $(key)?.closest(
            ".form-row, .checkbox-row"
          );

        if (row) {
          row.hidden = true;
        }
      }

      if ($("paymentBox")) {
        $("paymentBox").hidden = true;
      }

      if (help) {
        help.hidden = true;
      }

      $("password").minLength = 16;

      $("confirmPassword").minLength = 16;

      const label = $("agree")
        .closest("label")
        ?.querySelector("span");

      if (label) {
        label.textContent =
          "I confirm this is an isolated test account.";
      }

      message(
        "Verified staging. Select a test scenario. No Stripe charge will be made."
      );
    }

    /* ======================================================
       CLEAR COMPLETED SIGNUP INFORMATION
    ====================================================== */

    function finish() {
      done = true;

      pending = null;

      $("password").value = "";

      $("confirmPassword").value = "";
    }

    /* ======================================================
       MAIN SIGNUP AND CHECKOUT HANDLER
    ====================================================== */

    async function submit(event) {
      event.preventDefault();

      if (
        !ready ||
        busy ||
        done ||
        conflict
      ) {
        return;
      }

      summary.hidden = true;

      [...errors].forEach(clear);

      if (val("website")) {
        return message(
          "Unable to submit this form.",
          "error"
        );
      }

      let stage = "validation";

      try {
        if (!pending) {
          if (!form.reportValidity()) {
            return;
          }

          pending = payload();
        }

        busy = true;

        paint();

        stage = "signup";

        /* ==================================================
           TEST MEMBER CREATION
        ================================================== */

        if (testing) {
          if (
            !token ||
            token !== adminToken()
          ) {
            fail(
              "ADMIN_LOGIN_REQUIRED",
              "Reload and sign in again."
            );
          }

          const { data: d } = await request(
            signup,
            pending,
            token
          );

          if (
            d?.simulated !== true ||

            d.signupComplete !== true ||

            d.paymentVerified !== false ||

            !uuid.test(d.id) ||

            d.scenarioId !==
              pending.scenarioId ||

            d.slotNumber !==
              pending.member.slotNumber ||

            d.membershipType !==
              pending.member.membershipType ||

            d.email !==
              "member-" +
              d.id +
              "@cardleo-test.invalid" ||

            (
              pending.referralCode &&
              !d.referralLinked
            )
          ) {
            fail(
              "TESTING_SIGNUP_NOT_CONFIRMED",
              "Test registration could not be confirmed."
            );
          }

          finish();

          $("testingCredentialNotice").textContent =
            "Test email: " +
            d.email +
            " · Referral: " +
            (d.referralCode || "Unavailable");

          return message(
            "Test member created. Use the Testing Center to simulate payments.",
            "success"
          );
        }

        /* ==================================================
           CREATE REGULAR MEMBER
        ================================================== */

        if (!member) {
          message(
            "Creating your pending account…"
          );

          member = verifySignup(
            await request(
              signup,
              pending
            )
          );
        }

        /* ==================================================
           CREATE $45 STRIPE CHECKOUT
        ================================================== */

        stage = "checkout";

        message(
          "Preparing your $45 Stripe checkout…"
        );

        const started = new Date();

        const result = await request(
          checkout,
          {
            signup_id: member,

            email: pending.email,

            password: pending.password
          }
        );

        const url = verifyCheckout(
          result,
          started
        );

        /* ==================================================
           PREVIOUS PAYMENT AWAITING VERIFICATION
        ================================================== */

        if (!url) {
          finish();

          return message(
            "Checkout is complete. Payment verification is pending. Do not pay again.",
            "warning"
          );
        }

        /* ==================================================
           REDIRECT TO STRIPE
        ================================================== */

        message(
          "Opening secure Stripe checkout…",
          "success"
        );

        location.assign(url);

        finish();

      } catch (error) {
        if (
          stage === "signup" &&
          [
            "VALIDATION_FAILED",
            "SIGNUP_VALIDATION_FAILED",
            "SIGNUP_ALREADY_EXISTS",
            "INVALID_TEST_SIGNUP",
            "TESTING_MEMBER_INPUT_INVALID",
            "TESTING_MEMBER_CONFLICT"
          ].includes(error.code)
        ) {
          pending = null;
        }

        busy = false;

        paint();

        report(error);

      } finally {
        busy = false;

        paint();
      }
    }

    /* ======================================================
       INITIALIZE SIGNUP FORM
    ====================================================== */

    form.addEventListener(
      "submit",
      submit
    );

    /* REMOVE OLD RESUME CHECKOUT BUTTON */

    $("signupResumeButton")?.remove();

    /* VERIFY REQUIRED PAGE ELEMENTS */

    if (
      !status ||

      !summary ||

      ![
        "firstName",
        "lastName",
        "password",
        "confirmPassword",
        "agree",
        "state",
        "referralCode"
      ].every($) ||

      (
        !testing &&
        (
          !help ||
          !consent ||
          ![
            "city",
            "phone",
            "email"
          ].every($)
        )
      )
    ) {
      if ($("signupStartup")) {
        $("signupStartup").textContent =
          "Signup is unavailable. Reload the page or contact support.";
      }

      return;
    }

    if ($("signupStartup")) {
      $("signupStartup").hidden = true;
    }

    if (!testing) {
      setupRegular();
    }

    /* ======================================================
       LIVE FIELD VALIDATION
    ====================================================== */

    for (const key of fields) {
      $(key)?.addEventListener(
        "input",
        () => {
          if (
            busy ||
            pending ||
            done
          ) {
            return;
          }

          clear(key);

          if (key === "referralCode") {
            conflict = false;

            try {
              showReferral(
                referral(val(key))
              );
            } catch {
              showReferral("");
            }

            paint();
          }

          if (!errors.size) {
            summary.hidden = true;
          }
        }
      );
    }

    /* ======================================================
       CLEAR SENSITIVE INFORMATION WHEN LEAVING
    ====================================================== */

    window.addEventListener(
      "pagehide",
      () => {
        pending = null;

        token = "";

        $("password").value = "";

        $("confirmPassword").value = "";
      }
    );

    window.addEventListener(
      "pageshow",
      event => {
        if (event.persisted) {
          location.reload();
        }
      }
    );

    /* ======================================================
       LOAD REFERRAL FROM INVITATION LINK
    ====================================================== */

    try {
      const code = fromQuery(query);

      if (code) {
        $("referralCode").value = code;
      }

      showReferral(code);

    } catch (error) {
      conflict = true;

      report(error);
    }

    /* ======================================================
       FINAL PAGE INITIALIZATION
    ====================================================== */

    if (testing) {
      paint();

      setupTesting()
        .then(() => {
          ready = true;
        })
        .catch(report)
        .finally(paint);

    } else {
      ready = true;

      if (
        [
          "cancelled",
          "canceled"
        ].includes(
          query.get("payment")
        )
      ) {
        message(
          "Checkout closed. Check your account before trying again. You can retry with the same signup details.",
          "warning"
        );
      }

      paint();
    }
  }

  /* ========================================================
     START APPLICATION
  ======================================================== */

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      init,
      {
        once: true
      }
    );
  } else {
    init();
  }
})();