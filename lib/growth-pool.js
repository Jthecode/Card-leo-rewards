/**
 * Card Leo Rewards — File 6
 * Path: lib/growth-pool.js
 *
 * COMPANY-BUILDING GROWTH POOL
 *
 * One shared pool.
 *
 * $2 per verified $20 paid membership period.
 *
 * $45 initial membership:
 *   $25 activation = $0 pool contribution
 *   $20 first month = $2 pool contribution
 *
 * $20 monthly renewal = $2 pool contribution
 *
 * $40 arrears = $4 pool contribution
 *
 * $1,000 Founder purchase = $0 pool contribution
 *
 * Three-month distribution periods.
 *
 * Server-only.
 *
 * Callers must authorize admin/cron access
 * to global reports and period closing.
 *
 * Member IDs must come from authenticated
 * server context.
 *
 * The payment ledger verifies Stripe.
 * Supabase atomically records allocations
 * and closes periods.
 *
 * Payout processing is separate.
 *
 * This file does not transfer money.
 *
 * Historical growth_pool tables remain separate
 * from current CLR ledger balances.
 */

import { createHash } from "node:crypto";

import {
  PROGRAM_RULES,
  getFirstRegularRenewalUnixTimestamp,
} from "./program-rules.js";

import {
  PaymentLedgerError,
  recordPaidInvoice,
  recordPaidCheckoutSession,
} from "./payment-ledger.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

/* ======================================================
   GROWTH POOL CONFIGURATION
====================================================== */

export const GROWTH_POOL_ID = 1;

export const GROWTH_POOL_NAME =
  "Card Leo Growth Pool";

export const GROWTH_POOL_CONTRIBUTION_CENTS =
  PROGRAM_RULES.pool
    .contributionCentsPerMonthlyPayment;

export const GROWTH_POOL_CONTRIBUTION_DOLLARS =
  GROWTH_POOL_CONTRIBUTION_CENTS / 100;

export const GROWTH_POOL_CURRENCY = "USD";

/* ======================================================
   HISTORICAL DATABASE TABLES
====================================================== */

export const GROWTH_POOL_TRANSACTIONS_TABLE =
  "growth_pool_transactions";

export const GROWTH_POOL_TABLE =
  "growth_pool";

export const DEFAULT_GROWTH_POOL_KEY =
  "card_leo_growth_pool";

export const DEFAULT_TRANSACTION_TYPE =
  "monthly_membership_contribution";

/* ======================================================
   GENERAL HELPERS
====================================================== */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const iso = value =>
  value &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

/* ======================================================
   GROWTH POOL ERRORS
====================================================== */

export class GrowthPoolError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "GrowthPoolError";

    this.status = status;

    this.code = code;
  }
}

function problem(status, code, message) {
  return new GrowthPoolError(
    status,
    code,
    message
  );
}

function unavailable() {
  return problem(
    503,
    "GROWTH_POOL_UNAVAILABLE",
    "Growth Pool information is temporarily unavailable."
  );
}

function mismatch() {
  return problem(
    409,
    "POOL_PAYMENT_REQUIRES_REVIEW",
    "Payment and pool allocations require reconciliation."
  );
}

/* ======================================================
   MEMBER ID VALIDATION
====================================================== */

function id(value) {
  if (!UUID.test(text(value))) {
    throw problem(
      400,
      "GROWTH_POOL_MEMBER_REQUIRED",
      "A valid signup member ID is required."
    );
  }

  return value.trim().toLowerCase();
}

/* ======================================================
   INTEGER MONEY VALIDATION
====================================================== */

function cents(value) {
  if (
    value == null ||
    value === "" ||
    typeof value === "boolean"
  ) {
    throw unavailable();
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw unavailable();
  }

  return number;
}

/* ======================================================
   CENTS TO DOLLARS
====================================================== */

export function centsToDollars(value) {
  const number = Number(value ?? 0);

  if (!Number.isSafeInteger(number)) {
    throw unavailable();
  }

  return number / 100;
}

/* ======================================================
   DOLLARS TO CENTS
====================================================== */

export function dollarsToCents(value) {
  if (
    value == null ||
    value === "" ||
    typeof value === "boolean"
  ) {
    throw unavailable();
  }

  const number = Number(value);

  const rounded = Math.round(
    number * 100
  );

  if (
    !Number.isFinite(number) ||

    number < 0 ||

    !Number.isSafeInteger(rounded) ||

    Math.abs(
      number * 100 - rounded
    ) > 0.000001
  ) {
    throw unavailable();
  }

  return rounded;
}

/* ======================================================
   VERIFIED PAYMENT CONTRIBUTION UNITS

   One unit equals one qualifying $20 membership
   payment and one $2 pool allocation.
====================================================== */

function units(kind, amount) {
  const r = PROGRAM_RULES.regular;

  /* $45 initial membership */

  if (
    kind === "initial_membership" &&

    amount === r.initialChargeCents &&

    amount ===
      r.enrollmentCents +
      r.monthlyCents
  ) {
    return 1;
  }

  /* $20 recurring membership */

  if (
    kind === "monthly" &&

    amount === r.monthlyCents
  ) {
    return 1;
  }

  /* Multiple missed membership periods */

  if (
    kind === "arrears" &&

    amount > 0 &&

    amount % r.monthlyCents === 0
  ) {
    return amount / r.monthlyCents;
  }

  /* Legacy $25 activation only */

  if (
    kind === "enrollment" &&

    amount === r.enrollmentCents
  ) {
    return 0;
  }

  /* $1,000 lifetime Founder purchase */

  if (
    kind === "founder" &&

    amount ===
      PROGRAM_RULES.founder.purchaseCents
  ) {
    return 0;
  }

  throw mismatch();
}

/* ======================================================
   INITIAL MEMBERSHIP ACCOUNTING PERIOD

   Uses the same billing rules as checkout,
   payment-ledger and webhook processing.
====================================================== */

function firstPeriod(paidAt) {
  if (!iso(paidAt)) {
    throw mismatch();
  }

  const renewal =
    getFirstRegularRenewalUnixTimestamp(
      new Date(paidAt)
    );

  const date = new Date(
    renewal * 1000
  );

  date.setUTCMonth(
    date.getUTCMonth() - 1
  );

  return date
    .toISOString()
    .slice(0, 10);
}

/* ======================================================
   SAFE INTEGER TOTALS
====================================================== */

function sum(rows, field) {
  return rows.reduce(
    (total, row) => {
      const number =
        total + cents(row[field]);

      if (!Number.isSafeInteger(number)) {
        throw unavailable();
      }

      return number;
    },
    0
  );
}

/* ======================================================
   MEMBER QUALIFICATION
====================================================== */

export function isGrowthPoolQualifyingMember(
  member = {}
) {
  return (
    member.entitlements
      ?.membershipActive === true
  );
}

/* ======================================================
   QUALIFYING STRIPE EVENTS
====================================================== */

export function isQualifyingGrowthPoolEventType(
  value
) {
  return [
    "invoice.paid",

    "invoice.payment_succeeded",

    "checkout.session.completed",

    "checkout.session.async_payment_succeeded",
  ].includes(text(value));
}

/* ======================================================
   INITIAL MEMBERSHIP ACTIVATION DETECTION

   Event classification alone does not authorize
   a financial contribution.
====================================================== */

export function isInitialMembershipActivation({
  invoiceBillingReason = "",
} = {}) {
  return (
    text(invoiceBillingReason) ===
    "subscription_create"
  );
}

/* ======================================================
   SANITIZE MEMBER INFORMATION
====================================================== */

export function sanitizeGrowthPoolMember(
  member
) {
  if (!member) {
    return null;
  }

  return {
    id: member.id,

    email:
      text(member.email).toLowerCase(),

    firstName:
      text(member.first_name),

    lastName:
      text(member.last_name),

    status:
      text(member.status),

    paymentStatus:
      text(member.payment_status),

    membershipStatus:
      text(member.membership_status),
  };
}

/* ======================================================
   IDEMPOTENCY KEY
====================================================== */

export function buildGrowthPoolIdempotencyKey({
  invoiceId = "",

  checkoutSessionId = "",

  stripeEventId = "",
} = {}) {
  if (
    /^in_[A-Za-z0-9_]+$/.test(
      text(invoiceId)
    )
  ) {
    return `growth:invoice:${text(invoiceId)}`;
  }

  if (
    /^cs_[A-Za-z0-9_]+$/.test(
      text(checkoutSessionId)
    )
  ) {
    return `growth:checkout:${text(checkoutSessionId)}`;
  }

  if (
    /^evt_[A-Za-z0-9_]+$/.test(
      text(stripeEventId)
    )
  ) {
    return `growth:event:${text(stripeEventId)}`;
  }

  return "";
}

/* ======================================================
   EXTERNAL GROWTH POOL REFERENCE
====================================================== */

export function buildGrowthPoolReference(
  options = {}
) {
  const key =
    buildGrowthPoolIdempotencyKey(options);

  return key
    ? `gp_${createHash("sha256")
        .update(key)
        .digest("hex")
        .slice(0, 32)}`
    : "";
}

/* ======================================================
   SANITIZE GROWTH POOL TRANSACTION
====================================================== */

export function sanitizeGrowthPoolTransaction(
  row
) {
  if (!row) {
    return null;
  }

  const amountCents =
    row.amount_cents != null
      ? cents(row.amount_cents)
      : dollarsToCents(row.amount);

  return {
    id: row.id,

    growthPoolId:
      GROWTH_POOL_ID,

    signupId:
      row.signup_id ||
      row.member_id ||
      null,

    memberId:
      row.member_id ||
      row.signup_id ||
      null,

    memberEmail:
      text(row.member_email).toLowerCase(),

    transactionType:
      row.transaction_type ||
      DEFAULT_TRANSACTION_TYPE,

    status:
      row.status,

    amountCents,

    amount:
      amountCents / 100,

    currency:
      GROWTH_POOL_CURRENCY,

    provider:
      "stripe",

    stripeEventId:
      text(row.stripe_event_id),

    stripeEventType:
      text(row.stripe_event_type),

    stripeCheckoutSessionId:
      text(row.stripe_checkout_session_id),

    stripeInvoiceId:
      text(row.stripe_invoice_id),

    stripeSubscriptionId:
      text(row.stripe_subscription_id),

    stripeCustomerId:
      text(row.stripe_customer_id),

    stripePaymentIntentId:
      text(row.stripe_payment_intent_id),

    idempotencyKey:
      row.idempotency_key || null,

    externalReference:
      row.external_reference || null,

    description:
      row.description || null,

    metadata: {
      billingPeriodStart:
        row.billing_period_start ||
        null,

      stateCode:
        row.attribution_state_code ||
        null,
    },

    processedAt:
      iso(row.processed_at),

    createdAt:
      iso(row.created_at),

    updatedAt:
      iso(row.updated_at),

    paymentId:
      row.payment_id || null,

    ledgerSource:
      row.payment_id
        ? "clr"
        : "legacy_history",
  };
}

/* ======================================================
   PREVIEW TRANSACTION PAYLOAD

   Preview only.
   Does not insert or transfer money.
====================================================== */

export function buildGrowthPoolTransactionPayload({
  member,

  invoiceId,

  billingPeriodStart,
} = {}) {
  const memberId = id(member?.id);

  if (
    !/^in_[A-Za-z0-9_]+$/.test(
      text(invoiceId)
    ) ||

    !/^\d{4}-\d{2}-\d{2}$/.test(
      text(billingPeriodStart)
    )
  ) {
    throw problem(
      400,
      "VERIFIED_POOL_PAYMENT_REQUIRED",
      "An invoice and billing period are required for this preview."
    );
  }

  return {
    signup_id:
      memberId,

    stripe_invoice_id:
      text(invoiceId),

    billing_period_start:
      billingPeriodStart,

    amount_cents:
      GROWTH_POOL_CONTRIBUTION_CENTS,

    currency:
      GROWTH_POOL_CURRENCY,

    transaction_type:
      DEFAULT_TRANSACTION_TYPE,

    status:
      "unverified_preview",

    preview_only:
      true,
  };
}

/* ======================================================
   GROWTH POOL SERVICE FACTORY
====================================================== */

export function createGrowthPoolService({
  getClient = async () =>
    (
      await import(
        "./supabase-admin.js"
      )
    ).supabaseAdmin,

  getEntitlements =
    getMemberEntitlements,

  verifyInvoice =
    recordPaidInvoice,

  verifyCheckout =
    recordPaidCheckoutSession,

  timeoutMs = 8000,
} = {}) {

  if (
    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid Growth Pool timeout."
    );
  }

  /* ====================================================
     REQUEST TIMEOUT
  ==================================================== */

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(unavailable()),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /* ====================================================
     DATABASE READ
  ==================================================== */

  async function read(
    query,
    optional = false
  ) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      if (
        optional &&

        [
          "42P01",
          "PGRST205",
        ].includes(result.error.code)
      ) {
        return null;
      }

      throw unavailable();
    }

    return result.data;
  }

  /* ====================================================
     PAGINATED DATABASE READ
  ==================================================== */

  async function all(
    build,
    optional = false
  ) {
    const rows = [];

    for (
      let offset = 0;
      offset <= 100000;
      offset += 500
    ) {
      const page = await read(
        build().range(
          offset,
          offset + 499
        ),
        optional
      );

      if (
        page === null &&
        optional &&
        offset === 0
      ) {
        return [];
      }

      if (!Array.isArray(page)) {
        throw unavailable();
      }

      rows.push(...page);

      if (rows.length > 100000) {
        throw unavailable();
      }

      if (page.length < 500) {
        return rows;
      }
    }

    throw unavailable();
  }

  /* ====================================================
     SAFE SERVICE WRAPPER
  ==================================================== */

  function safe(fn) {
    return async (...args) => {
      try {
        return await fn(...args);

      } catch (error) {
        if (
          error instanceof GrowthPoolError ||

          error instanceof PaymentLedgerError
        ) {
          throw error;
        }

        throw unavailable();
      }
    };
  }

  /* ====================================================
     VERIFIED MONTHLY ALLOCATIONS

     Supported payment types:

     initial_membership
     monthly
     arrears

     Enrollment-only and Founder purchases
     cannot fund pool allocations.
  ==================================================== */

  async function allocations(
    client,

    {
      memberId = null,

      paymentId = null,
    } = {}
  ) {
    const rows = await all(() => {
      let query = client
        .from("clr_monthly_allocations")
        .select("*");

      if (memberId) {
        query = query.eq(
          "signup_id",
          memberId
        );
      }

      if (paymentId) {
        query = query.eq(
          "payment_id",
          paymentId
        );
      }

      return query.order("id");
    });

    const result = [];

    const periods = new Set();

    const counts = new Map();

    /* ==================================================
       PROCESS PAYMENTS IN BATCHES
    ================================================== */

    for (
      let offset = 0;
      offset < rows.length;
      offset += 100
    ) {
      const batch = rows.slice(
        offset,
        offset + 100
      );

      const payments = await read(
        client
          .from("clr_payments")
          .select("*")
          .in(
            "id",
            [
              ...new Set(
                batch.map(
                  allocation =>
                    allocation.payment_id
                )
              ),
            ]
          )
      );

      if (!Array.isArray(payments)) {
        throw unavailable();
      }

      const byId = new Map(
        payments.map(payment => [
          payment.id,
          payment,
        ])
      );

      /* ==================================================
         VERIFY EACH ALLOCATION
      ================================================== */

      for (const allocation of batch) {
        const payment = byId.get(
          allocation.payment_id
        );

        if (
          !payment ||

          payment.signup_id !==
            allocation.signup_id ||

          payment.currency !==
            PROGRAM_RULES.currency ||

          payment.provider !== "stripe" ||

          !/^in_[A-Za-z0-9_]+$/.test(
            payment.stripe_invoice_id || ""
          ) ||

          cents(payment.expected_cents) !==
            cents(payment.collected_cents) ||

          (
            memberId &&
            memberId !== payment.signup_id
          ) ||

          (
            paymentId &&
            paymentId !== payment.id
          ) ||

          cents(allocation.pool_cents) !==
            GROWTH_POOL_CONTRIBUTION_CENTS ||

          cents(allocation.amount_cents) !==
            PROGRAM_RULES.regular.monthlyCents
        ) {
          throw unavailable();
        }

        /* ================================================
           VERIFY ACCOUNTING PERIOD
        ================================================ */

        const day =
          allocation.billing_period_start;

        const key =
          payment.signup_id + ":" + day;

        const expected = units(
          payment.payment_kind,

          cents(payment.collected_cents)
        );

        if (
          !expected ||

          periods.has(key) ||

          !/^\d{4}-\d{2}-10$/.test(day) ||

          !iso(day) ||

          !iso(payment.paid_at) ||

          (
            payment.payment_kind ===
              "initial_membership" &&

            day !== firstPeriod(
              payment.paid_at
            )
          )
        ) {
          throw mismatch();
        }

        periods.add(key);

        /* ================================================
           VERIFY ALLOCATION COUNT

           $45 signup = one allocation
           $20 renewal = one allocation
           $40 arrears = two allocations
        ================================================ */

        const group =
          counts.get(payment.id) || {
            expected,

            count: 0,
          };

        if (
          group.expected !== expected ||

          ++group.count > expected
        ) {
          throw mismatch();
        }

        counts.set(
          payment.id,
          group
        );

        /* ================================================
           BUILD VERIFIED CONTRIBUTION
        ================================================ */

        result.push({
          payment_kind:
            payment.payment_kind,

          id:
            allocation.id,

          payment_id:
            payment.id,

          signup_id:
            allocation.signup_id,

          billing_period_start:
            allocation.billing_period_start,

          attribution_state_code:
            allocation.attribution_state_code,

          amount_cents:
            allocation.pool_cents,

          transaction_type:
            DEFAULT_TRANSACTION_TYPE,

          status:
            payment.status === "paid" &&

            cents(payment.refunded_cents) === 0

              ? "completed"
              : "requires_review",

          stripe_invoice_id:
            payment.stripe_invoice_id,

          stripe_payment_intent_id:
            payment.stripe_payment_intent_id,

          idempotency_key:
            `growth:allocation:${allocation.id}`,

          external_reference:
            `clr-allocation:${allocation.id}`,

          description:
            "Pool contribution from a verified monthly billing period",

          processed_at:
            payment.paid_at,

          created_at:
            allocation.allocated_at,

          updated_at:
            null,
        });
      }
    }

    /* ==================================================
       CONFIRM ALL PRESENT PAYMENT GROUPS RECONCILE
    ================================================== */

    for (const group of counts.values()) {
      if (group.count !== group.expected) {
        throw mismatch();
      }
    }

    return result.sort(
      (a, b) =>
        String(
          b.processed_at || ""
        ).localeCompare(
          String(a.processed_at || "")
        ) ||

        String(a.id).localeCompare(
          String(b.id)
        )
    );
  }

  /* ====================================================
     GET MEMBER BY ID
  ==================================================== */

  const getGrowthPoolMemberById = safe(
    async value => {
      const memberId = id(value);

      const context = await bounded(
        getEntitlements(memberId)
      );

      if (
        context?.member?.id !== memberId ||

        !context.entitlements
      ) {
        throw unavailable();
      }

      return {
        ...context.member,

        entitlements:
          context.entitlements,
      };
    }
  );

  /* ====================================================
     GET MEMBER BY EMAIL
  ==================================================== */

  const getGrowthPoolMemberByEmail = safe(
    async email => {
      const clean =
        text(email).toLowerCase();

      if (
        !clean ||

        clean.length > 254 ||

        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
          clean
        )
      ) {
        throw problem(
          400,
          "INVALID_MEMBER_EMAIL",
          "A valid member email is required."
        );
      }

      const client = await bounded(
        getClient()
      );

      const matches = await read(
        client
          .from("signups")
          .select("id")
          .ilike(
            "email",
            clean.replace(
              /[\\%_]/g,
              "\\$&"
            )
          )
          .limit(2)
      );

      if (!Array.isArray(matches)) {
        throw unavailable();
      }

      if (matches.length > 1) {
        throw problem(
          409,
          "AMBIGUOUS_MEMBER_EMAIL",
          "More than one member uses this email."
        );
      }

      return matches.length
        ? getGrowthPoolMemberById(
            matches[0].id
          )
        : null;
    }
  );

  /* ====================================================
     CREATE OR VERIFY GROWTH POOL CONTRIBUTION

     The payment ledger records the financial
     transaction through Supabase.

     This service reads and validates the resulting
     allocation without inserting another credit.
  ==================================================== */

  const createGrowthPoolContribution = safe(
    async (options = {}) => {
      const ownerIds = [
        options.memberId,

        options.member?.id,
      ]
        .filter(
          value => value != null
        )
        .map(id);

      if (
        !ownerIds.length ||

        new Set(ownerIds).size !== 1
      ) {
        throw problem(
          400,
          "GROWTH_POOL_MEMBER_REQUIRED",
          "Provide one consistent signup member ID."
        );
      }

      const memberId = ownerIds[0];

      const invoice = text(
        options.invoiceId
      );

      const checkout = text(
        options.checkoutSessionId
      );

      if (
        (!invoice && !checkout) ||

        (
          invoice &&
          !/^in_[A-Za-z0-9_]+$/.test(invoice)
        ) ||

        (
          checkout &&
          !/^cs_[A-Za-z0-9_]+$/.test(checkout)
        )
      ) {
        throw problem(
          400,
          "VERIFIED_POOL_PAYMENT_REQUIRED",
          "A Stripe invoice or checkout ID is required; event IDs or force flags cannot create money."
        );
      }

      /* ==================================================
         VERIFY STRIPE PAYMENT
      ================================================== */

      const payment = invoice

        ? await bounded(
            verifyInvoice({
              memberId,

              invoiceId: invoice,
            })
          )

        : await bounded(
            verifyCheckout({
              memberId,

              checkoutSessionId:
                checkout,
            })
          );

      if (payment?.skipped === true) {
        return {
          success: true,

          created: false,

          alreadyExists: false,

          skipped: true,

          reason: payment.reason,
        };
      }

      /* ==================================================
         REQUIRE A COMPLETELY VERIFIED PAYMENT
      ================================================== */

      if (
        payment?.recorded !== true ||

        payment.usable !== true ||

        payment.payment?.currency !== "usd" ||

        payment.payment.status !== "paid" ||

        payment.payment.refundedCents !== 0 ||

        payment.payment.expectedCents !==
          payment.payment.collectedCents ||

        !UUID.test(
          payment.payment.id || ""
        ) ||

        (
          invoice &&

          payment.payment.invoiceId !== invoice
        ) ||

        !Array.isArray(
          payment.billingPeriodStarts
        ) ||

        payment.requiresReview !== false ||

        payment.payment?.memberId !== memberId
      ) {
        throw problem(
          409,
          "POOL_PAYMENT_REQUIRES_REVIEW",
          "The payment cannot currently fund pool contributions."
        );
      }

      /* ==================================================
         READ DATABASE ALLOCATIONS
      ================================================== */

      const client = await bounded(
        getClient()
      );

      const rows = await allocations(
        client,

        {
          memberId,

          paymentId:
            payment.payment.id,
        }
      );

      /* ==================================================
         VERIFY CONTRIBUTION COUNT AND PERIODS
      ================================================== */

      const p = payment.payment;

      const count = units(
        p.paymentKind,

        cents(p.collectedCents)
      );

      const verified = new Set(
        payment.billingPeriodStarts
      );

      if (
        rows.length !== count ||

        verified.size !== count ||

        payment.billingPeriodStarts.length
          !== count ||

        rows.some(
          row =>
            row.status !== "completed" ||

            row.payment_kind !==
              p.paymentKind ||

            row.stripe_invoice_id !==
              p.invoiceId ||

            !verified.has(
              row.billing_period_start
            )
        )
      ) {
        throw mismatch();
      }

      /* ==================================================
         CONTRIBUTION RESPONSE
      ================================================== */

      return {
        success: true,

        created:
          payment.duplicate !== true &&
          rows.length > 0,

        alreadyExists:
          payment.duplicate === true &&
          rows.length > 0,

        skipped:
          rows.length === 0,

        reason:
          rows.length
            ? null
            : "payment_has_no_monthly_units",

        contributionCount:
          rows.length,

        contributionCents:
          sum(
            rows,
            "amount_cents"
          ),

        transaction:
          rows.length
            ? sanitizeGrowthPoolTransaction(
                rows[0]
              )
            : null,

        transactions:
          rows.map(
            sanitizeGrowthPoolTransaction
          ),

        message:
          "Pool allocations are recorded atomically in Supabase. No separate legacy credit was inserted.",
      };
    }
  );

  /* ====================================================
     MEMBER ACTIVATION COMPATIBILITY
  ==================================================== */

  const processGrowthPoolMemberActivation =
    createGrowthPoolContribution;

  /* ====================================================
     HISTORICAL TRANSACTION LOOKUP
  ==================================================== */

  async function legacyLookup(
    column,
    value
  ) {
    const client = await bounded(
      getClient()
    );

    return read(
      client
        .from(
          GROWTH_POOL_TRANSACTIONS_TABLE
        )
        .select("*")
        .eq(
          "growth_pool_id",
          GROWTH_POOL_ID
        )
        .eq(column, value)
        .maybeSingle(),

      true
    );
  }

  /* ====================================================
     TRANSACTION BY STRIPE EVENT
  ==================================================== */

  const getGrowthPoolTransactionByStripeEvent =
    safe(
      async value =>
        legacyLookup(
          "stripe_event_id",
          text(value)
        )
    );

  /* ====================================================
     TRANSACTION BY CHECKOUT SESSION
  ==================================================== */

  const getGrowthPoolTransactionByCheckoutSession =
    safe(
      async value =>
        legacyLookup(
          "stripe_checkout_session_id",
          text(value)
        )
    );

  /* ====================================================
     TRANSACTION BY IDEMPOTENCY KEY
  ==================================================== */

  const getGrowthPoolTransactionByIdempotencyKey =
    safe(
      async value => {
        const key = text(value);

        const client = await bounded(
          getClient()
        );

        if (
          key.startsWith(
            "growth:allocation:"
          )
        ) {
          const allocationId = id(
            key.slice(
              "growth:allocation:".length
            )
          );

          const rows =
            await allocations(client);

          return (
            rows.find(
              allocation =>
                allocation.id ===
                allocationId
            ) || null
          );
        }

        if (
          key.startsWith(
            "growth:invoice:"
          )
        ) {
          const invoiceId = key.slice(
            "growth:invoice:".length
          );

          const payment = await read(
            client
              .from("clr_payments")
              .select("id,signup_id")
              .eq(
                "stripe_invoice_id",
                invoiceId
              )
              .maybeSingle()
          );

          if (payment) {
            return (
              await allocations(
                client,

                {
                  memberId:
                    payment.signup_id,

                  paymentId:
                    payment.id,
                }
              )
            )[0] || null;
          }
        }

        return legacyLookup(
          "idempotency_key",
          key
        );
      }
    );

  /* ====================================================
     FIND EXISTING CONTRIBUTION
  ==================================================== */

  const findExistingGrowthPoolContribution =
    safe(
      async options => {
        const key =
          buildGrowthPoolIdempotencyKey(
            options
          );

        return key
          ? getGrowthPoolTransactionByIdempotencyKey(
              key
            )
          : null;
      }
    );

  /* ====================================================
     GET MEMBER'S LATEST COMPLETED CONTRIBUTION
  ==================================================== */

  const getGrowthPoolActivationForMember =
    safe(
      async memberId => {
        const client = await bounded(
          getClient()
        );

        return (
          await allocations(
            client,

            {
              memberId: id(memberId),
            }
          )
        ).find(
          allocation =>
            allocation.status ===
            "completed"
        ) || null;
      }
    );

  /* ====================================================
     MEMBER CONTRIBUTION STATUS
  ==================================================== */

  const getMemberGrowthPoolContributionStatus =
    safe(
      async memberId => {
        const client = await bounded(
          getClient()
        );

        const rows = await allocations(
          client,

          {
            memberId: id(memberId),
          }
        );

        const valid = rows.filter(
          allocation =>
            allocation.status ===
            "completed"
        );

        return {
          contributed:
            valid.length > 0,

          contributionCount:
            valid.length,

          contributionCents:
            sum(
              valid,
              "amount_cents"
            ),

          transaction:
            valid.length
              ? sanitizeGrowthPoolTransaction(
                  valid[0]
                )
              : null,
        };
      }
    );

  /* ====================================================
     RECENT GROWTH POOL TRANSACTIONS
  ==================================================== */

  const getRecentGrowthPoolTransactions =
    safe(
      async ({ limit = 50 } = {}) => {
        const count =
          Number.isSafeInteger(
            Number(limit)
          ) &&

          Number(limit) > 0

            ? Math.min(
                Number(limit),
                500
              )
            : 50;

        const client = await bounded(
          getClient()
        );

        return (
          await allocations(client)
        )
          .slice(0, count)
          .map(
            sanitizeGrowthPoolTransaction
          );
      }
    );

  /* ====================================================
     COMPLETE GROWTH POOL TOTALS

     Includes:

     - Initial $45 membership allocations
     - Monthly renewal allocations
     - Arrears allocations
     - Founder award liabilities
     - Settled Founder payouts
     - Reconciliation status
  ==================================================== */

  const getGrowthPoolTotals = safe(
    async () => {
      const client = await bounded(
        getClient()
      );

      const results =
        await Promise.allSettled([
          allocations(client),

          all(() =>
            client
              .from(
                "clr_reward_awards"
              )
              .select("*")
              .eq(
                "award_kind",
                "founder_pool"
              )
              .order("id")
          ),

          all(() =>
            client
              .from(
                "clr_payout_items"
              )
              .select("*")
              .order("id")
          ),
        ]);

      if (
        results.some(
          result =>
            result.status !==
            "fulfilled"
        )
      ) {
        throw unavailable();
      }

      const [
        rows,

        awards,

        items,
      ] = results.map(
        result => result.value
      );

      if (
        awards.some(
          award =>
            award.currency !== "usd"
        )
      ) {
        throw unavailable();
      }

      const byId = new Map(
        awards.map(award => [
          award.id,
          award,
        ])
      );

      /* ==================================================
         VERIFIED SETTLED FOUNDER PAYOUTS
      ================================================== */

      const settled = items.filter(
        payout =>
          payout.status === "settled" &&

          byId.has(payout.award_id)
      );

      if (
        settled.some(
          payout =>
            cents(
              payout.amount_cents
            ) !==

            cents(
              byId.get(
                payout.award_id
              ).amount_cents
            )
        )
      ) {
        throw unavailable();
      }

      /* ==================================================
         QUALIFYING CONTRIBUTIONS
      ================================================== */

      const valid = rows.filter(
        allocation =>
          allocation.status ===
          "completed"
      );

      const total = sum(
        valid,
        "amount_cents"
      );

      const paid = sum(
        settled,
        "amount_cents"
      );

      const liabilities = sum(
        awards.filter(
          award =>
            award.status !==
            "reversed"
        ),

        "amount_cents"
      );

      /* ==================================================
         FINANCIAL SUMMARY
      ================================================== */

      return {
        growthPoolId:
          GROWTH_POOL_ID,

        poolKey:
          DEFAULT_GROWTH_POOL_KEY,

        poolName:
          GROWTH_POOL_NAME,

        currency:
          GROWTH_POOL_CURRENCY,

        balanceCents:
          total - paid,

        balance:
          (total - paid) / 100,

        totalContributionsCents:
          total,

        totalContributionsAmount:
          total / 100,

        contributionCount:
          valid.length,

        transactionCount:
          rows.length,

        uniqueMemberCount:
          new Set(
            valid.map(
              allocation =>
                allocation.signup_id
            )
          ).size,

        contributionAmountCents:
          GROWTH_POOL_CONTRIBUTION_CENTS,

        contributionAmount:
          GROWTH_POOL_CONTRIBUTION_DOLLARS,

        allocatedFounderSharesCents:
          liabilities,

        settledFounderPayoutsCents:
          paid,

        uncommittedCents:
          total - liabilities,

        payoutIntervalMonths:
          PROGRAM_RULES.pool
            .payoutIntervalMonths,

        lastContributionAt:
          valid[0]?.processed_at ||
          null,

        updatedAt:
          null,

        createdAt:
          null,

        source:
          "clr_monthly_allocations",

        requiresProviderVerificationBeforePayout:
          true,

        reconciliation: {
          requiresReview:
            total < liabilities ||

            total < paid ||

            rows.some(
              allocation =>
                allocation.status !==
                "completed"
            ),

          historicalBalancesIncluded:
            false,

          matches:
            null,
        },
      };
    }
  );

  /* ====================================================
     CALCULATE CONTRIBUTION TOTALS
  ==================================================== */

  const calculateGrowthPoolTotalsFromTransactions =
    safe(
      async () => {
        const totals =
          await getGrowthPoolTotals();

        return {
          totalCents:
            totals.totalContributionsCents,

          total:
            totals.totalContributionsAmount,

          contributionCount:
            totals.contributionCount,

          uniqueMemberCount:
            totals.uniqueMemberCount,

          lastContributionAt:
            totals.lastContributionAt,
        };
      }
    );

  /* ====================================================
     GROWTH POOL SUMMARY
  ==================================================== */

  const getGrowthPoolSummaryRow = safe(
    async () => {
      const totals =
        await getGrowthPoolTotals();

      return {
        id:
          GROWTH_POOL_ID,

        pool_name:
          GROWTH_POOL_NAME,

        balance:
          totals.balance,

        total_contributed:
          totals.totalContributionsAmount,

        total_members_contributed:
          totals.uniqueMemberCount,

        created_at:
          null,

        updated_at:
          null,

        source:
          totals.source,

        calculated:
          true,
      };
    }
  );

  /* ====================================================
     LEGACY SUMMARY COMPATIBILITY

     Current balances are calculated directly
     from verified ledger data.
  ==================================================== */

  const syncGrowthPoolSummary =
    getGrowthPoolSummaryRow;

  const rebuildGrowthPoolSummary =
    getGrowthPoolSummaryRow;

  /* ====================================================
     HISTORICAL GROWTH POOL RECORDS
  ==================================================== */

  const getLegacyGrowthPoolHistory = safe(
    async ({ limit = 50 } = {}) => {
      const client = await bounded(
        getClient()
      );

      const summary = await read(
        client
          .from(GROWTH_POOL_TABLE)
          .select("*")
          .eq(
            "id",
            GROWTH_POOL_ID
          )
          .maybeSingle(),

        true
      );

      const count =
        Number.isSafeInteger(
          Number(limit)
        ) &&

        Number(limit) > 0

          ? Math.min(
              Number(limit),
              500
            )
          : 50;

      const rows = await read(
        client
          .from(
            GROWTH_POOL_TRANSACTIONS_TABLE
          )
          .select("*")
          .eq(
            "growth_pool_id",
            GROWTH_POOL_ID
          )
          .order(
            "created_at",
            {
              ascending: false,
            }
          )
          .order("id")
          .limit(count),

        true
      );

      return {
        historicalOnly:
          true,

        includedInCurrentPool:
          false,

        summary,

        transactions:
          (rows || []).map(
            sanitizeGrowthPoolTransaction
          ),
      };
    }
  );

  /* ====================================================
     CLOSE QUARTERLY GROWTH POOL PERIOD

     Database procedure validates:

     - Financial processing configuration
     - Approved allocation policy
     - Period start date
     - Three-month period completion
     - Contribution reconciliation
     - Founder eligibility

     Closing a period records eligible awards.
     Actual transfers are handled separately.
  ==================================================== */

  const closeGrowthPoolPeriod = safe(
    async ({ periodStart }) => {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(
          text(periodStart)
        ) ||

        !Number.isFinite(
          Date.parse(
            `${periodStart}T00:00:00Z`
          )
        ) ||

        new Date(
          `${periodStart}T00:00:00Z`
        )
          .toISOString()
          .slice(0, 10) !== periodStart
      ) {
        throw problem(
          400,
          "INVALID_POOL_PERIOD",
          "Provide a valid YYYY-MM-DD pool period start."
        );
      }

      const client = await bounded(
        getClient()
      );

      const result = await bounded(
        client
          .rpc(
            "clr_close_pool_period",

            {
              p_period_start:
                periodStart,
            }
          )
          .abortSignal(
            AbortSignal.timeout(
              timeoutMs
            )
          )
      );

      if (result.error) {
        if (
          result.error.message ===
          "CLR_PROCESSING_DISABLED"
        ) {
          throw problem(
            503,
            "POOL_PROCESSING_DISABLED",
            "Financial processing is not enabled."
          );
        }

        if (
          result.error.code ===
          "P0001"
        ) {
          throw problem(
            409,
            "POOL_PERIOD_REQUIRES_REVIEW",
            "Check the approved state-allocation policy, first period, timezone, period completion and contribution reconciliation before closing."
          );
        }

        throw unavailable();
      }

      if (!result.data?.id) {
        throw unavailable();
      }

      return {
        period:
          result.data,

        moneyTransferred:
          false,

        message:
          "Period recorded by the database. Founder awards remain subject to hold, recruit and payout verification requirements.",
      };
    }
  );

  /* ====================================================
     PUBLIC SERVICE METHODS
  ==================================================== */

  return Object.freeze({
    getGrowthPoolMemberById,

    getGrowthPoolMemberByEmail,

    createGrowthPoolContribution,

    processGrowthPoolMemberActivation,

    findExistingGrowthPoolContribution,

    getGrowthPoolTransactionByIdempotencyKey,

    getGrowthPoolTransactionByStripeEvent,

    getGrowthPoolTransactionByCheckoutSession,

    getGrowthPoolActivationForMember,

    getGrowthPoolSummaryRow,

    calculateGrowthPoolTotalsFromTransactions,

    syncGrowthPoolSummary,

    rebuildGrowthPoolSummary,

    getGrowthPoolTotals,

    getRecentGrowthPoolTransactions,

    getMemberGrowthPoolContributionStatus,

    getLegacyGrowthPoolHistory,

    closeGrowthPoolPeriod,
  });
}

/* ======================================================
   SAFE DEBUG CONFIGURATION
====================================================== */

export function getGrowthPoolConfigForDebug() {
  return {
    growthPoolId:
      GROWTH_POOL_ID,

    poolName:
      GROWTH_POOL_NAME,

    poolKey:
      DEFAULT_GROWTH_POOL_KEY,

    contributionCents:
      GROWTH_POOL_CONTRIBUTION_CENTS,

    contributionAmount:
      GROWTH_POOL_CONTRIBUTION_DOLLARS,

    currency:
      GROWTH_POOL_CURRENCY,

    transactionType:
      DEFAULT_TRANSACTION_TYPE,

    transactionsTable:
      "clr_monthly_allocations",

    summaryTable:
      null,

    historicalTransactionsTable:
      GROWTH_POOL_TRANSACTIONS_TABLE,

    historicalSummaryTable:
      GROWTH_POOL_TABLE,

    payoutIntervalMonths:
      PROGRAM_RULES.pool.payoutIntervalMonths,

    provider:
      "stripe",

    initialActivationOnly:
      false,

    forceCanCreateContribution:
      false,
  };
}

/* ======================================================
   DEFAULT GROWTH POOL SERVICE
====================================================== */

const growthPool =
  createGrowthPoolService();

/* ======================================================
   NAMED EXPORTS
====================================================== */

export const {
  getGrowthPoolMemberById,

  getGrowthPoolMemberByEmail,

  createGrowthPoolContribution,

  processGrowthPoolMemberActivation,

  findExistingGrowthPoolContribution,

  getGrowthPoolTransactionByIdempotencyKey,

  getGrowthPoolTransactionByStripeEvent,

  getGrowthPoolTransactionByCheckoutSession,

  getGrowthPoolActivationForMember,

  getGrowthPoolSummaryRow,

  calculateGrowthPoolTotalsFromTransactions,

  syncGrowthPoolSummary,

  rebuildGrowthPoolSummary,

  getGrowthPoolTotals,

  getRecentGrowthPoolTransactions,

  getMemberGrowthPoolContributionStatus,

  getLegacyGrowthPoolHistory,

  closeGrowthPoolPeriod,
} = growthPool;

/* ======================================================
   DEFAULT EXPORT
====================================================== */

export default growthPool;