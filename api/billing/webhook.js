/**
 * Card Leo Rewards
 * File 5
 * Path: api/billing/webhook.js
 *
 * Stripe billing webhook.
 *
 * REGULAR MEMBERSHIP
 *
 * $25 activation
 * $20 first month
 * $45 total due at registration
 *
 * $20 recurring membership beginning on the
 * 10th of the following calendar month.
 *
 * FOUNDER MEMBERSHIP
 *
 * $1,000 lifetime membership.
 * No additional regular activation fee.
 * No recurring monthly membership fee.
 *
 * Responsibilities:
 *
 * - Verify Stripe webhook signatures.
 * - Verify Stripe environment.
 * - Record verified payments through payment-ledger.
 * - Confirm Founder purchases through founders service.
 * - Recalculate verified membership status.
 * - Coordinate Access enrollment.
 * - Preserve pending Access imports for reconciliation.
 *
 * Never activate from a browser redirect.
 * Never mark Access OPEN without provider confirmation.
 * Never automatically repeat an ambiguous Access import.
 * Never create duplicate reward allocations.
 */

import {
  PROGRAM_RULES,
  getFirstRegularRenewalUnixTimestamp,
} from "../../lib/program-rules.js";

/* ======================================================
   VERCEL WEBHOOK CONFIGURATION

   Stripe requires the original raw request body.
====================================================== */

export const config = {
  api: {
    bodyParser: false,
  },
};

/* ======================================================
   CONSTANTS
====================================================== */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const id = value =>
  typeof value === "string"
    ? value
    : value?.id;

const subId = object =>
  id(
    object?.subscription ||
    object?.parent
      ?.subscription_details
      ?.subscription
  );

const memberKey = value =>
  typeof value === "number"
    ? text(String(value))
    : text(value);

const ACCESS_IN_PROGRESS =
  "ACCESS_SYNC_IN_PROGRESS";

const ACCESS_PENDING =
  "ACCESS_AMT_IMPORT_PENDING";

/* ======================================================
   BLOCKED ACCOUNT STATUSES
====================================================== */

const BLOCKED = new Set([
  "blocked",
  "banned",
  "disabled",
  "suspended",
  "paused",
  "denied",
  "rejected",
  "closed",
  "deleted",
  "fraud",
  "canceled",
  "cancelled",
]);

/* ======================================================
   SUPPORTED STRIPE EVENTS
====================================================== */

const EVENTS = new Set([
  "checkout.session.completed",

  "checkout.session.async_payment_succeeded",

  "checkout.session.async_payment_failed",

  "checkout.session.expired",

  "invoice.paid",

  "invoice.payment_succeeded",

  "invoice.payment_failed",

  "invoice.payment_action_required",

  "invoice.voided",

  "invoice.marked_uncollectible",

  "customer.subscription.created",

  "customer.subscription.updated",

  "customer.subscription.deleted",

  "customer.subscription.paused",

  "customer.subscription.resumed",

  "customer.updated",

  "charge.refunded",

  "charge.dispute.created",

  "charge.dispute.updated",

  "charge.dispute.closed",
]);

/* ======================================================
   DEFERRED ACCESS ERRORS
====================================================== */

const DEFERRED_ACCESS_ERRORS = new Set([
  "ACCESS_SYNC_PENDING_REVIEW",

  "ACCESS_SYNC_RETRY_REQUIRED",

  "ACCESS_MEMBER_KEY_STORAGE_REQUIRED",

  "ACCESS_MEMBER_KEY_MISMATCH",
]);

/* ======================================================
   WEBHOOK ERRORS
====================================================== */

class WebhookError extends Error {
  constructor(status, code) {
    super(code);

    this.name = "WebhookError";

    this.status = status;

    this.code = code;
  }
}

const retry = (
  code = "BILLING_WEBHOOK_RETRY_REQUIRED"
) => new WebhookError(503, code);

const review = () =>
  retry(
    "BILLING_WEBHOOK_RECONCILIATION_REQUIRED"
  );

/* ======================================================
   STRIPE IDENTIFIER VALIDATION
====================================================== */

function providerId(value, prefix) {
  const normalized = id(value);

  if (
    typeof normalized !== "string" ||

    !normalized.startsWith(prefix) ||

    !/^[A-Za-z0-9_]+$/.test(normalized)
  ) {
    throw review();
  }

  return normalized;
}

/* ======================================================
   EXTRACT MEMBER REFERENCES
====================================================== */

function memberReferences(object) {
  return [
    object?.metadata?.signup_id,

    object?.metadata?.member_id,

    object?.subscription_details
      ?.metadata?.signup_id,

    object?.subscription_details
      ?.metadata?.member_id,

    object?.parent
      ?.subscription_details
      ?.metadata?.signup_id,

    object?.parent
      ?.subscription_details
      ?.metadata?.member_id,

    object?.object === "checkout.session"
      ? object.client_reference_id
      : null,
  ].filter(
    value =>
      value != null &&
      value !== ""
  );
}

/* ======================================================
   RAW WEBHOOK REQUEST BODY
====================================================== */

async function rawBody(
  req,
  max = 1048576
) {
  const supplied =
    req.rawBody ?? req.body;

  if (
    Buffer.isBuffer(supplied) ||
    typeof supplied === "string"
  ) {
    const buffer =
      Buffer.isBuffer(supplied)
        ? supplied
        : Buffer.from(
            supplied,
            "utf8"
          );

    if (buffer.length > max) {
      throw new WebhookError(
        413,
        "WEBHOOK_BODY_TOO_LARGE"
      );
    }

    return buffer;
  }

  if (supplied != null) {
    throw new WebhookError(
      400,
      "WEBHOOK_RAW_BODY_REQUIRED"
    );
  }

  const chunks = [];

  let size = 0;

  for await (const part of req) {
    const buffer =
      Buffer.isBuffer(part)
        ? part
        : Buffer.from(part);

    size += buffer.length;

    if (size > max) {
      throw new WebhookError(
        413,
        "WEBHOOK_BODY_TOO_LARGE"
      );
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}

/* ======================================================
   BILLING WEBHOOK FACTORY
====================================================== */

export function createBillingWebhookHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getStripe = async key => {
    const { default: Stripe } =
      await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",

      timeout: 8000,

      maxNetworkRetries: 0,
    });
  },

  getLedger = async () =>
    (
      await import(
        "../../lib/payment-ledger.js"
      )
    ).default,

  getFounders = async () =>
    (
      await import(
        "../../lib/founders.js"
      )
    ).default,

  getEntitlements = async memberId =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(memberId),

  getAccess = async () =>
    import("../../lib/access-amt.js"),

  now = () => Date.now(),

  timeoutMs = 10000,
} = {}) {

  if (
    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid webhook timeout."
    );
  }

  /* ====================================================
     REQUEST TIMEOUT
  ==================================================== */

  async function bounded(promise) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(promise),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(retry()),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /* ====================================================
     CURRENT TIME
  ==================================================== */

  function time() {
    const value = now();

    if (!Number.isFinite(value)) {
      throw retry();
    }

    return value;
  }

  /* ====================================================
     SUPABASE DATABASE REQUESTS
  ==================================================== */

  async function read(query) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      throw retry(
        "BILLING_DATABASE_UPDATE_REQUIRED"
      );
    }

    return result.data;
  }

  /* ====================================================
     LOAD SIGNUP RECORD
  ==================================================== */

  async function load(client, owner) {
    const row = await read(
      client
        .from("signups")
        .select("*")
        .eq("id", owner)
        .maybeSingle()
    );

    if (!row || row.id !== owner) {
      throw review();
    }

    return row;
  }

  /* ====================================================
     VERIFY STRIPE OBJECT
  ==================================================== */

  function assertObject(
    object,
    kind,
    live
  ) {
    if (
      !object ||

      object.object !== kind ||

      object.livemode !== live ||

      !text(object.id)
    ) {
      throw review();
    }
  }

  /* ====================================================
     VERIFY MEMBER OWNERSHIP REFERENCES
  ==================================================== */

  function assertReferences(
    objects,
    owner
  ) {
    const references =
      objects.flatMap(memberReferences);

    if (
      references.some(
        value =>
          !UUID.test(value) ||
          value !== owner
      )
    ) {
      throw review();
    }

    return references.length > 0;
  }

  /* ====================================================
     CONCURRENT UPDATE PROTECTION
  ==================================================== */

  async function compareAndSave(
    client,
    row,
    fields
  ) {
    const previous =
      Date.parse(row.updated_at);

    const stamp = new Date(
      Math.max(
        time(),

        Number.isFinite(previous)
          ? previous + 1
          : 0
      )
    ).toISOString();

    let query = client
      .from("signups")
      .update({
        ...fields,

        updated_at: stamp,
      })
      .eq("id", row.id);

    query =
      row.updated_at == null
        ? query.is(
            "updated_at",
            null
          )
        : query.eq(
            "updated_at",
            row.updated_at
          );

    for (const key of [
      "status",

      "payment_status",

      "membership_status",

      "account_status",

      "approval_status",

      "access_member_identifier",

      "access_member_key",

      "access_member_status",

      "access_perks_ready",

      "access_sync_error",

      "access_synced_at",
    ]) {
      if (Object.hasOwn(row, key)) {
        query =
          row[key] == null
            ? query.is(key, null)
            : query.eq(key, row[key]);
      }
    }

    const saved = await read(
      query
        .select("*")
        .maybeSingle()
    );

    if (!saved) {
      throw retry(
        "BILLING_MEMBER_CHANGED_RETRY"
      );
    }

    return saved;
  }

  /* ====================================================
     RESOLVE STRIPE CUSTOMER AND MEMBER
  ==================================================== */

  async function resolveOwner(
    client,
    stripe,
    object,
    live
  ) {
    let customer =
      object.object === "customer"
        ? object
        : null;

    if (!customer && object.customer) {
      customer = await bounded(
        stripe.customers.retrieve(
          providerId(
            object.customer,
            "cus_"
          )
        )
      );
    }

    let subscription =
      object.object === "subscription"
        ? object
        : null;

    if (
      !subscription &&
      subId(object)
    ) {
      subscription = await bounded(
        stripe.subscriptions.retrieve(
          providerId(
            subId(object),
            "sub_"
          )
        )
      );
    }

    if (subscription) {
      assertObject(
        subscription,
        "subscription",
        live
      );

      if (!customer) {
        customer = await bounded(
          stripe.customers.retrieve(
            providerId(
              subscription.customer,
              "cus_"
            )
          )
        );
      }

      if (
        id(subscription.customer)
          !== customer?.id
      ) {
        throw review();
      }
    }

    if (customer) {
      assertObject(
        customer,
        "customer",
        live
      );

      if (customer.deleted) {
        throw review();
      }

      if (
        object.object !== "customer" &&

        object.customer &&

        id(object.customer) !== customer.id
      ) {
        throw review();
      }
    }

    const references = [
      object,

      customer,

      subscription,
    ].flatMap(memberReferences);

    if (
      references.some(
        value => !UUID.test(value)
      ) ||

      new Set(references).size > 1
    ) {
      throw review();
    }

    let row;

    if (references.length) {
      row = await load(
        client,
        references[0]
      );

    } else if (customer) {
      const rows = await read(
        client
          .from("signups")
          .select("*")
          .eq(
            "stripe_customer_id",
            customer.id
          )
          .limit(2)
      );

      if (
        !Array.isArray(rows) ||
        rows.length > 1
      ) {
        throw review();
      }

      row = rows[0];
    }

    if (!row) {
      return null;
    }

    assertReferences(
      [
        object,
        customer,
        subscription,
      ],
      row.id
    );

    if (
      row.stripe_customer_id &&

      row.stripe_customer_id !== customer?.id
    ) {
      throw review();
    }

    if (!customer) {
      throw review();
    }

    /* Verify unique customer ownership. */

    const owners = await read(
      client
        .from("signups")
        .select("id")
        .eq(
          "stripe_customer_id",
          customer.id
        )
        .limit(2)
    );

    if (
      !Array.isArray(owners) ||

      owners.some(
        candidate =>
          candidate.id !== row.id
      )
    ) {
      throw review();
    }

    if (
      subscription &&

      row.stripe_subscription_id &&

      row.stripe_subscription_id
        !== subscription.id
    ) {
      throw review();
    }

    /* Save verified Stripe identifiers. */

    if (
      !row.stripe_customer_id ||

      (
        subscription &&
        !row.stripe_subscription_id
      )
    ) {
      row = await compareAndSave(
        client,

        row,

        {
          stripe_customer_id:
            customer.id,

          ...(
            subscription
              ? {
                  stripe_subscription_id:
                    subscription.id,
                }
              : {}
          ),
        }
      );
    }

    return row;
  }

  /* ====================================================
     ACCESS PERKS ENROLLMENT AND SUSPENSION
  ==================================================== */

  async function reconcileAccess(
    client,
    row,
    forceReview = false
  ) {
    const context = await bounded(
      getEntitlements(row.id)
    );

    if (
      context?.member?.id !== row.id ||

      typeof context.entitlements
        ?.canUseBenefits !== "boolean"
    ) {
      throw review();
    }

    const desired =
      !forceReview &&
      context.entitlements.canUseBenefits
        ? "OPEN"
        : "SUSPEND";

    const access = await bounded(
      getAccess()
    );

    const identifier =
      text(row.access_member_identifier) ||

      access.buildMemberCustomerIdentifier(
        row
      );

    if (!identifier) {
      throw retry(
        "ACCESS_MEMBER_IDENTIFIER_REQUIRED"
      );
    }

    /*
     * An earlier import may already have reached
     * Access Development.
     *
     * Preserve the pending state for reconciliation.
     */

    if (
      [
        ACCESS_IN_PROGRESS,
        ACCESS_PENDING,
      ].includes(
        text(row.access_sync_error)
      ) ||

      text(row.access_member_status)
        .toUpperCase() === "SYNC_PENDING"
    ) {
      throw retry(
        "ACCESS_SYNC_PENDING_REVIEW"
      );
    }

    /*
     * If the existing provider-confirmed snapshot
     * already matches, avoid another import.
     */

    if (
      text(row.access_member_status)
        .toUpperCase() === desired &&

      row.access_perks_ready ===
        (desired === "OPEN") &&

      text(row.access_member_identifier)
        === identifier &&

      Number.isFinite(
        Date.parse(row.access_synced_at)
      ) &&

      !row.access_sync_error
    ) {
      return desired;
    }

    const locked = await compareAndSave(
      client,

      row,

      {
        access_member_identifier:
          identifier,

        access_sync_error:
          ACCESS_IN_PROGRESS,
      }
    );

    let snapshot;

    let providerConfirmed = false;

    try {
      const result = await bounded(
        desired === "OPEN"

          ? access.syncMemberToAccessAmt(
              locked,
              {
                timeoutMs: Math.max(
                  1,
                  timeoutMs - 100
                ),
              }
            )

          : access.suspendMemberInAccessAmt(
              locked,
              {
                timeoutMs: Math.max(
                  1,
                  timeoutMs - 100
                ),
              }
            )
      );

      snapshot =
        access.buildAccessMemberSnapshot(
          locked,
          result
        );

      providerConfirmed = true;

      if (
        snapshot.access_member_identifier
          !== identifier ||

        snapshot.access_member_status
          !== desired ||

        snapshot.access_perks_ready !==
          (desired === "OPEN") ||

        !Number.isFinite(
          Date.parse(
            snapshot.access_synced_at
          )
        )
      ) {
        throw retry(
          "ACCESS_AMT_RESULT_INVALID"
        );
      }

      const returnedKey = memberKey(
        snapshot.access_member_key
      );

      const existingKey = memberKey(
        locked.access_member_key
      );

      if (
        returnedKey &&

        !Object.hasOwn(
          locked,
          "access_member_key"
        )
      ) {
        throw retry(
          "ACCESS_MEMBER_KEY_STORAGE_REQUIRED"
        );
      }

      if (
        returnedKey &&
        returnedKey !== identifier
      ) {
        throw retry(
          "ACCESS_MEMBER_KEY_MISMATCH"
        );
      }

      if (
        returnedKey &&
        existingKey &&
        returnedKey !== existingKey
      ) {
        throw retry(
          "ACCESS_MEMBER_KEY_MISMATCH"
        );
      }

      const latest = await bounded(
        getEntitlements(locked.id)
      );

      if (
        latest?.member?.id !== locked.id ||

        typeof latest.entitlements
          ?.canUseBenefits !== "boolean" ||

        (
          !forceReview &&

          (
            latest.entitlements.canUseBenefits
              ? "OPEN"
              : "SUSPEND"
          ) !== desired
        )
      ) {
        throw retry(
          "ACCESS_SYNC_REVIEW_REQUIRED"
        );
      }

    } catch (error) {
      const code = text(error?.code);

      const httpStatus = error?.status;

      const rejected =
        code === "ACCESS_AMT_REQUEST_FAILED" &&

        Number.isInteger(httpStatus) &&

        httpStatus >= 400 &&

        httpStatus < 500 &&

        httpStatus !== 408;

      const preSubmissionFailure = [
        "ACCESS_AMT_DISABLED",

        "ACCESS_AMT_TOKEN_MISSING",

        "ACCESS_AMT_URL_INVALID",

        "ACCESS_AMT_URL_NOT_ALLOWED",

        "ACCESS_AMT_PAYLOAD_REQUIRED",

        "ACCESS_AMT_MEMBER_PAYLOAD_INVALID",

        "ACCESS_MEMBER_EMAIL_REQUIRED",

        "ACCESS_MEMBER_IDENTIFIER_INVALID",

        "ACCESS_MEMBER_IDENTIFIER_TOO_LONG",

        "ACCESS_MEMBER_STATUS_INVALID",

        "ACCESS_MEMBERSHIP_NOT_ELIGIBLE",

        "ACCESS_ELIGIBILITY_UNAVAILABLE",

        "ACCESS_SIGNUP_ID_REQUIRED",
      ].includes(code);

      const canRetry =
        !providerConfirmed &&

        (
          rejected ||
          preSubmissionFailure
        );

      const failureCode =
        rejected
          ? `ACCESS_AMT_REQUEST_FAILED (HTTP ${httpStatus})`

          : preSubmissionFailure
            ? code
            : ACCESS_PENDING;

      const preserveSuspended =
        text(
          locked.access_member_status
        ).toUpperCase() === "SUSPEND";

      await compareAndSave(
        client,

        locked,

        {
          access_perks_ready: false,

          access_member_status:
            preserveSuspended
              ? "SUSPEND"

              : canRetry
                ? "sync_failed"
                : "sync_pending",

          access_sync_error:
            canRetry
              ? failureCode
              : ACCESS_PENDING,
        }
      );

      if (
        code ===
          "ACCESS_MEMBER_KEY_STORAGE_REQUIRED" ||

        code ===
          "ACCESS_MEMBER_KEY_MISMATCH"
      ) {
        throw retry(code);
      }

      throw retry(
        canRetry
          ? "ACCESS_SYNC_RETRY_REQUIRED"
          : "ACCESS_SYNC_PENDING_REVIEW"
      );
    }

    const returnedKey = memberKey(
      snapshot.access_member_key
    );

    await compareAndSave(
      client,

      locked,

      {
        access_member_identifier:
          snapshot.access_member_identifier,

        ...(
          returnedKey
            ? {
                access_member_key:
                  returnedKey,
              }
            : {}
        ),

        access_member_status:
          snapshot.access_member_status,

        access_perks_ready:
          snapshot.access_perks_ready,

        access_synced_at:
          snapshot.access_synced_at,

        ...(
          Object.hasOwn(
            locked,
            "access_suspended_at"
          )
            ? {
                access_suspended_at:
                  desired === "SUSPEND"
                    ? snapshot.access_synced_at
                    : null,
              }
            : {}
        ),

        access_sync_error: null,
      }
    );

    return desired;
  }

  /* ====================================================
     VERIFY MEMBERSHIP PAYMENT PROOF

     NEW REGULAR MEMBERSHIP:

     $25 activation
     $20 first month
     $45 collected

     LEGACY MEMBERSHIP:

     $25 enrollment with existing subscription trial

     RECURRING MEMBERSHIP:

     $20 per verified billing period
  ==================================================== */

  function paymentMatches(
    proof,
    subscription,
    owner,
    live
  ) {
    const p = proof?.payment;

    const periods =
      proof?.billingPeriodStarts;

    /*
     * Require a verified ledger payment belonging
     * to the current member and latest invoice.
     */

    if (
      !proof?.recorded ||

      proof.usable !== true ||

      proof.requiresReview !== false ||

      p?.status !== "paid" ||

      p.memberId !== owner ||

      p.livemode !== live ||

      p.currency !== "usd" ||

      p.refundedCents !== 0 ||

      p.invoiceId !==
        id(subscription.latest_invoice) ||

      p.expectedCents !== p.collectedCents ||

      !Array.isArray(periods)
    ) {
      return false;
    }

    const rules = PROGRAM_RULES.regular;

    /* ==================================================
       ACTIVE RECURRING SUBSCRIPTIONS
    ================================================== */

    if (subscription.status === "active") {
      const current = new Date(
        subscription.current_period_start *
        1000
      )
        .toISOString()
        .slice(0, 10);

      return (
        (
          p.paymentKind === "monthly"

            ? periods.length === 1

            : p.paymentKind === "arrears" &&
              periods.length > 1
        ) &&

        periods.includes(current) &&

        p.collectedCents ===
          periods.length * rules.monthlyCents
      );
    }

    const meta =
      subscription.metadata || {};

    /* ==================================================
       EXISTING LEGACY $25 ENROLLMENTS

       A new $45 checkout cannot downgrade to
       an activation-only payment.
    ================================================== */

    if (p.paymentKind === "enrollment") {
      return (
        !meta.initial_payment_kind &&

        !meta.checkout_attempt_id &&

        !meta.first_month_amount &&

        !meta.initial_charge_amount &&

        periods.length === 0 &&

        p.collectedCents ===
          rules.enrollmentCents
      );
    }

    /* ==================================================
       NEW $45 INITIAL MEMBERSHIP VERIFICATION
    ================================================== */

    if (
      p.paymentKind !== "initial_membership" ||

      p.collectedCents !== 4500 ||

      rules.initialChargeCents !== 4500 ||

      rules.enrollmentCents !== 2500 ||

      rules.firstMonthCents !== 2000 ||

      rules.monthlyCents !== 2000 ||

      periods.length !== 1 ||

      !Number.isFinite(
        Date.parse(p.paidAt)
      )
    ) {
      return false;
    }

    /*
     * Calculate the verified renewal date using
     * the actual successful payment timestamp.
     */

    const renewal =
      getFirstRegularRenewalUnixTimestamp(
        new Date(p.paidAt)
      );

    const date = new Date(
      renewal * 1000
    );

    const next = date
      .toISOString()
      .slice(0, 10);

    /*
     * Convert next month's renewal key into
     * the initial paid month's accounting key.
     */

    date.setUTCMonth(
      date.getUTCMonth() - 1
    );

    return (
      periods[0] ===
        date.toISOString().slice(0, 10) &&

      subscription.trial_end === renewal &&

      meta.cardleo_membership_type ===
        "regular" &&

      meta.initial_payment_kind ===
        "initial_membership" &&

      UUID.test(
        meta.checkout_attempt_id || ""
      ) &&

      meta.first_monthly_charge_date ===
        next &&

      meta.activation_fee_amount === "25" &&

      meta.first_month_amount === "20" &&

      meta.initial_charge_amount === "45" &&

      meta.monthly_fee_amount === "20"
    );
  }

  /* ====================================================
     RECALCULATE CURRENT MEMBERSHIP
  ==================================================== */

  async function currentMembership(
    client,
    stripe,
    ledger,
    row,
    live,
    priorProof
  ) {
    const context = await bounded(
      getEntitlements(row.id)
    );

    if (
      context?.member?.id !== row.id ||

      !context.entitlements
    ) {
      throw review();
    }

    const blocked = [
      row.status,

      row.account_status,

      row.approval_status,
    ].some(
      value =>
        BLOCKED.has(
          text(value).toLowerCase()
        )
    );

    /* ==================================================
       LIFETIME FOUNDERS
    ================================================== */

    if (
      context.entitlements.membershipType
        === "founder"
    ) {
      return {
        active:
          !blocked &&

          context.entitlements
            .isLifetimeFounder === true,

        founder: true,

        paymentStatus:
          context.entitlements.isLifetimeFounder
            ? "paid"
            : "payment_review",
      };
    }

    /* ==================================================
       CHECK FOR REFUNDS AND DISPUTES
    ================================================== */

    const reversals = await read(
      client
        .from("clr_payments")
        .select("id")
        .eq("signup_id", row.id)
        .in("status", [
          "partially_refunded",
          "refunded",
          "disputed",
        ])
        .limit(1)
    );

    if (!Array.isArray(reversals)) {
      throw review();
    }

    if (reversals.length) {
      return {
        active: false,

        founder: false,

        paymentStatus: "payment_review",
      };
    }

    /* ==================================================
       REQUIRE STRIPE SUBSCRIPTION
    ================================================== */

    if (!row.stripe_subscription_id) {
      return {
        active: false,

        founder: false,

        paymentStatus: "unpaid",
      };
    }

    const subscriptionId = providerId(
      row.stripe_subscription_id,
      "sub_"
    );

    const subscription = await bounded(
      stripe.subscriptions.retrieve(
        subscriptionId
      )
    );

    assertObject(
      subscription,
      "subscription",
      live
    );

    if (
      subscription.id !== subscriptionId ||

      id(subscription.customer)
        !== row.stripe_customer_id ||

      !assertReferences(
        [subscription],
        row.id
      )
    ) {
      throw review();
    }

    /* ==================================================
       DETECT DUPLICATE SUBSCRIPTIONS
    ================================================== */

    const subscriptions = await bounded(
      stripe.subscriptions.list({
        customer: row.stripe_customer_id,

        status: "all",

        limit: 100,
      })
    );

    if (
      !Array.isArray(subscriptions.data) ||

      subscriptions.has_more !== false ||

      subscriptions.data.some(
        candidate =>
          candidate.id !== subscriptionId &&

          ![
            "canceled",
            "incomplete_expired",
          ].includes(candidate.status)
      )
    ) {
      throw review();
    }

    /* ==================================================
       SUBSCRIPTION STATUS
    ================================================== */

    const status = subscription.status;

    if (
      ![
        "active",
        "trialing",
      ].includes(status) ||

      subscription.pause_collection
    ) {
      return {
        active: false,

        founder: false,

        paymentStatus:
          status === "past_due"
            ? "past_due"
            : "unpaid",
      };
    }

    /*
     * The initial $45 payment can have a trialing
     * subscription because the recurring component
     * starts next month.
     */

    const end =
      status === "trialing"
        ? subscription.trial_end
        : subscription.current_period_end;

    if (
      !Number.isSafeInteger(end) ||

      end * 1000 <= time() ||

      !Number.isSafeInteger(
        subscription.current_period_start
      ) ||

      subscription.current_period_start *
        1000 > time()
    ) {
      throw review();
    }

    /* ==================================================
       OUTSTANDING INVOICE CHECKS
    ================================================== */

    for (
      const invoiceStatus of [
        "open",
        "uncollectible",
      ]
    ) {
      const overdue = await bounded(
        stripe.invoices.list({
          customer:
            row.stripe_customer_id,

          status: invoiceStatus,

          limit: 100,
        })
      );

      if (
        !Array.isArray(overdue.data) ||

        overdue.has_more !== false
      ) {
        throw review();
      }

      if (
        overdue.data.some(
          invoice =>
            subId(invoice) === subscriptionId &&

            invoice.amount_remaining > 0 &&

            (
              !Number.isSafeInteger(
                invoice.period_start
              ) ||

              invoice.period_start *
                1000 <= time()
            )
        )
      ) {
        return {
          active: false,

          founder: false,

          paymentStatus: "past_due",
        };
      }
    }

    /* ==================================================
       REQUIRE A CURRENT INVOICE
    ================================================== */

    if (!subscription.latest_invoice) {
      return {
        active: false,

        founder: false,

        paymentStatus: "unpaid",
      };
    }

    const invoiceId = providerId(
      subscription.latest_invoice,
      "in_"
    );

    /* ==================================================
       REUSE VERIFIED PAYMENT PROOF

       Avoid processing the same invoice twice
       during a single webhook request.
    ================================================== */

    const proof =
      priorProof?.payment?.invoiceId === invoiceId

        ? priorProof

        : await bounded(
            ledger.recordPaidInvoice({
              memberId: row.id,

              invoiceId,
            })
          );

    /* ==================================================
       VERIFY INITIAL OR RECURRING PAYMENT
    ================================================== */

    const valid = paymentMatches(
      proof,

      subscription,

      row.id,

      live
    );

    const active =
      !blocked && valid;

    return {
      active,

      founder: false,

      needsReview:
        !valid &&

        (
          proof?.recorded === true ||

          proof?.requiresReview === true
        ),

      paymentStatus:
        valid
          ? "paid"

          : proof?.recorded ||
            proof?.requiresReview

            ? "payment_review"
            : "unpaid",
    };
  }

  /* ====================================================
     UPDATE MEMBERSHIP AND BENEFITS
  ==================================================== */

  async function refreshMember(
    client,

    stripe,

    ledger,

    owner,

    live,

    forceReview = false,

    priorProof
  ) {
    const row = await load(
      client,
      owner
    );

    const state = await currentMembership(
      client,

      stripe,

      ledger,

      row,

      live,

      priorProof
    );

    if (forceReview) {
      state.active = false;

      state.paymentStatus =
        "payment_review";
    }

    const blocked = [
      row.status,

      row.account_status,

      row.approval_status,
    ].some(
      value =>
        BLOCKED.has(
          text(value).toLowerCase()
        )
    );

    /* ==================================================
       VERIFIED MEMBERSHIP STATE
    ================================================== */

    const patch = {
      ...(
        blocked
          ? {}

          : {
              status:
                forceReview
                  ? "suspended"

                  : state.active
                    ? "active"
                    : "inactive",
            }
      ),

      payment_status:
        state.paymentStatus,

      membership_status:
        state.active
          ? "active"
          : "inactive",

      ...(
        !state.active
          ? {
              access_perks_ready: false,
            }
          : {}
      ),
    };

    const changed =
      Object.entries(patch).some(
        ([key, value]) =>
          row[key] !== value
      );

    const saved =
      changed
        ? await compareAndSave(
            client,
            row,
            patch
          )
        : row;

    /* ==================================================
       ACCESS PERKS PROVISIONING
    ================================================== */

    let accessStatus;

    try {
      accessStatus = await reconcileAccess(
        client,

        saved,

        forceReview || !state.active
      );

    } catch (error) {
      const code = text(error?.code);

      if (
        !DEFERRED_ACCESS_ERRORS.has(code)
      ) {
        throw error;
      }

      const latest = await load(
        client,
        owner
      );

      const pendingState =
        latest.access_perks_ready === false &&

        (
          [
            "sync_pending",
            "sync_failed",
            "SUSPEND",
          ].includes(
            text(
              latest.access_member_status
            )
          ) ||

          text(
            latest.access_member_status
          ).toUpperCase() === "SUSPEND"
        ) &&

        Boolean(
          text(latest.access_sync_error)
        );

      if (!pendingState) {
        throw retry(
          "ACCESS_SYNC_STATE_NOT_SAVED"
        );
      }

      accessStatus =
        code === "ACCESS_SYNC_RETRY_REQUIRED"
          ? "RETRY_REQUIRED"
          : "REVIEW_REQUIRED";

      console.warn(
        "CARDLEO_ACCESS_RECONCILIATION_REQUIRED",
        {
          code,

          accessStatus,
        }
      );
    }

    if (state.needsReview) {
      throw review();
    }

    return {
      membershipActive:
        state.active,

      membershipType:
        state.founder
          ? "founder"
          : "regular",

      accessStatus,
    };
  }

  /* ====================================================
     RETRIEVE CURRENT STRIPE OBJECT

     Always retrieve the current provider object
     before applying financial or membership changes.
  ==================================================== */

  async function freshObject(
    stripe,
    event,
    live
  ) {
    const original =
      event.data?.object;

    if (!original?.id) {
      throw review();
    }

    let result;

    if (
      event.type.startsWith(
        "checkout.session."
      )
    ) {
      result = await bounded(
        stripe.checkout.sessions.retrieve(
          providerId(
            original.id,
            "cs_"
          )
        )
      );

    } else if (
      event.type.startsWith("invoice.")
    ) {
      result = await bounded(
        stripe.invoices.retrieve(
          providerId(
            original.id,
            "in_"
          )
        )
      );

    } else if (
      event.type.startsWith(
        "customer.subscription."
      )
    ) {
      result = await bounded(
        stripe.subscriptions.retrieve(
          providerId(
            original.id,
            "sub_"
          )
        )
      );

    } else if (
      event.type === "customer.updated"
    ) {
      result = await bounded(
        stripe.customers.retrieve(
          providerId(
            original.id,
            "cus_"
          )
        )
      );

    } else if (
      event.type === "charge.refunded"
    ) {
      result = await bounded(
        stripe.charges.retrieve(
          providerId(
            original.id,
            "ch_"
          )
        )
      );

    } else {
      result = await bounded(
        stripe.disputes.retrieve(
          providerId(
            original.id,
            "dp_"
          )
        )
      );
    }

    if (
      result?.id !== original.id ||

      result.livemode !== live ||

      result.object !== original.object
    ) {
      throw review();
    }

    return result;
  }

  /* ====================================================
     PROCESS VERIFIED STRIPE EVENT
  ==================================================== */

  async function processEvent(
    client,

    stripe,

    event,

    live
  ) {
    if (!EVENTS.has(event.type)) {
      return {
        ignored: true,

        reason: "UNHANDLED_EVENT",
      };
    }

    const object = await freshObject(
      stripe,
      event,
      live
    );

    let lookup = object;

    /* ==================================================
       DISPUTE OWNER LOOKUP
    ================================================== */

    if (object.object === "dispute") {
      lookup = await bounded(
        stripe.charges.retrieve(
          providerId(
            object.charge,
            "ch_"
          )
        )
      );

      assertObject(
        lookup,
        "charge",
        live
      );

      if (
        lookup.id !== id(object.charge)
      ) {
        throw review();
      }
    }

    /* ==================================================
       RESOLVE MEMBER
    ================================================== */

    const row = await resolveOwner(
      client,

      stripe,

      lookup,

      live
    );

    if (!row) {
      return {
        ignored: true,

        reason:
          "NO_LINKED_CARDLEO_MEMBER",
      };
    }

    const ledger = await bounded(
      getLedger()
    );

    let paymentResult = null;

    /* ==================================================
       CHECKOUT SESSION EVENTS
    ================================================== */

    if (
      object.object === "checkout.session"
    ) {
      const founder =
        object.metadata
          ?.cardleo_membership_type === "founder";

      /* ================================================
         FOUNDER CHECKOUT

         $1,000 lifetime membership.
      ================================================ */

      if (founder) {
        const founders = await bounded(
          getFounders()
        );

        const reservationId = text(
          object.metadata
            ?.founder_reservation_id
        );

        if (!UUID.test(reservationId)) {
          throw review();
        }

        if (
          object.status === "complete" &&

          object.payment_status === "paid"
        ) {
          if (
            ![
              "checkout.session.completed",

              "checkout.session.async_payment_succeeded",
            ].includes(event.type)
          ) {
            throw review();
          }

          paymentResult = await bounded(
            founders.confirmFounderPayment({
              memberId: row.id,

              reservationId,

              checkoutSessionId:
                object.id,

              stripeEventId:
                event.id,
            })
          );

        } else if (
          object.status === "expired" &&

          object.payment_status === "unpaid"
        ) {
          await bounded(
            founders.releaseExpiredFounderReservation({
              memberId: row.id,

              reservationId,
            })
          );

          return {
            founderReservationReleased:
              true,
          };

        } else {
          return {
            pending: true,

            reason:
              "FOUNDER_PAYMENT_NOT_CONFIRMED",
          };
        }

      /* ================================================
         REGULAR MEMBERSHIP CHECKOUT

         $45 combined initial charge.

         Payment ledger verifies the invoice,
         activation fee and first-month charge.
      ================================================ */

      } else if (
        object.mode === "subscription"
      ) {
        if (
          object.status !== "complete" ||

          object.payment_status !== "paid"
        ) {
          return {
            pending: true,

            reason:
              "REGULAR_CHECKOUT_NOT_PAID",
          };
        }

        paymentResult = await bounded(
          ledger.recordPaidCheckoutSession({
            memberId: row.id,

            checkoutSessionId:
              object.id,
          })
        );

      } else {
        return {
          ignored: true,

          reason:
            "UNRELATED_CHECKOUT_MODE",
        };
      }

    /* ==================================================
       INVOICE EVENTS

       Initial $45 membership.
       Monthly $20 membership.
       Verified arrears payments.
       Existing $25 legacy payments.
    ================================================== */

    } else if (
      object.object === "invoice"
    ) {
      if (object.status === "paid") {
        paymentResult = await bounded(
          ledger.recordPaidInvoice({
            memberId: row.id,

            invoiceId: object.id,
          })
        );
      }

    /* ==================================================
       REFUND EVENTS
    ================================================== */

    } else if (
      object.object === "charge"
    ) {
      paymentResult = await bounded(
        ledger.recordChargeRefund({
          memberId: row.id,

          chargeId: object.id,
        })
      );

    /* ==================================================
       DISPUTE EVENTS
    ================================================== */

    } else if (
      object.object === "dispute"
    ) {
      paymentResult = await bounded(
        ledger.recordDispute({
          memberId: row.id,

          disputeId: object.id,
        })
      );
    }

    /* ==================================================
       RECALCULATE MEMBERSHIP AND ACCESS
    ================================================== */

    const membership = await refreshMember(
      client,

      stripe,

      ledger,

      row.id,

      live,

      paymentResult?.requiresReview === true,

      paymentResult
    );

    if (paymentResult?.requiresReview) {
      throw review();
    }

    return {
      ...membership,

      paymentRecorded:
        paymentResult?.recorded === true,

      duplicatePayment:
        paymentResult?.duplicate === true,
    };
  }

  /* ====================================================
     MAIN WEBHOOK HANDLER
  ==================================================== */

  return async function handler(
    req,
    res
  ) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "no-store"
    );

    function send(status, value) {
      return res
        .status(status)
        .json(value);
    }

    /* ==================================================
       REQUIRE POST REQUEST
    ================================================== */

    if (req.method !== "POST") {
      res.setHeader(
        "Allow",
        "POST"
      );

      return send(405, {
        success: false,

        ok: false,

        code: "METHOD_NOT_ALLOWED",
      });
    }

    try {
      /* ================================================
         STRIPE CONFIGURATION
      ================================================ */

      const key = text(
        env.STRIPE_SECRET_KEY
      );

      const secret = text(
        env.STRIPE_WEBHOOK_SECRET
      );

      const match =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      if (
        !match ||

        !secret.startsWith("whsec_")
      ) {
        throw retry(
          "STRIPE_WEBHOOK_NOT_CONFIGURED"
        );
      }

      /* ================================================
         STRIPE SIGNATURE
      ================================================ */

      const signature =
        req.headers?.["stripe-signature"];

      if (
        typeof signature !== "string" ||
        !signature
      ) {
        throw new WebhookError(
          400,
          "STRIPE_SIGNATURE_MISSING"
        );
      }

      const stripe = await bounded(
        getStripe(key)
      );

      const raw = await bounded(
        rawBody(req)
      );

      let event;

      try {
        event =
          stripe.webhooks.constructEvent(
            raw,

            signature,

            secret,

            300
          );
      } catch {
        throw new WebhookError(
          400,
          "STRIPE_SIGNATURE_INVALID"
        );
      }

      /* ================================================
         VERIFY STRIPE EVENT ENVIRONMENT
      ================================================ */

      const live = match[1] === "live";

      if (
        !/^evt_[A-Za-z0-9_]+$/.test(
          event?.id || ""
        ) ||

        event.object !== "event" ||

        event.livemode !== live ||

        event.account ||

        !Number.isSafeInteger(
          event.created
        ) ||

        event.created * 1000 >
          time() + 300000
      ) {
        throw review();
      }

      /* ================================================
         IGNORE UNSUPPORTED EVENTS
      ================================================ */

      if (!EVENTS.has(event.type)) {
        return send(200, {
          received: true,

          success: true,

          ok: true,

          ignored: true,
        });
      }

      /* ================================================
         SUPABASE CONFIGURATION
      ================================================ */

      const client = await bounded(
        getClient()
      );

      const configuration = await read(
        client
          .from("clr_program_configuration")
          .select(
            "financial_processing_enabled,expected_stripe_livemode"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        configuration
          ?.expected_stripe_livemode !== live
      ) {
        throw retry(
          "STRIPE_MODE_MISMATCH"
        );
      }

      if (
        configuration
          .financial_processing_enabled !== true
      ) {
        throw retry(
          "FINANCIAL_PROCESSING_DISABLED"
        );
      }

      /* ================================================
         PROCESS PAYMENT AND MEMBERSHIP
      ================================================ */

      const result = await processEvent(
        client,

        stripe,

        event,

        live
      );

      return send(200, {
        received: true,

        success: true,

        ok: true,

        ...result,
      });

    } catch (error) {
      /* ================================================
         SAFE ERROR RESPONSE

         Do not log credentials, customer information,
         payment details or raw provider responses.
      ================================================ */

      const safe =
        error instanceof WebhookError
          ? error
          : retry();

      console.error(
        "CARDLEO_BILLING_WEBHOOK_FAILURE",
        {
          code: safe.code,

          status: safe.status,
        }
      );

      return send(
        safe.status,
        {
          received: false,

          success: false,

          ok: false,

          code: safe.code,

          message:
            safe.status < 500

              ? "Webhook request could not be verified."

              : "Webhook processing needs retry or administrative reconciliation.",
        }
      );
    }
  };
}

/* ======================================================
   DEFAULT EXPORT
====================================================== */

export default createBillingWebhookHandler();