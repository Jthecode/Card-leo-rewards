/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 5 — lib/payment-ledger.js
 * ============================================================================
 *
 * Server-only regular membership payment accounting.
 *
 * INITIAL REGULAR MEMBERSHIP
 *
 * $25 activation
 * $20 first membership month
 * $45 total signup payment
 *
 * MONTHLY RENEWALS
 *
 * $20 monthly beginning on the following month's 10th.
 *
 * REFERRAL COMMISSIONS
 *
 * One-time $7 direct referral.
 * One-time $1 second-level referral.
 * No recurring referral commissions.
 *
 * Supabase Migration 012 handles financial allocations.
 *
 * Member IDs must come from authenticated context
 * or a verified webhook.
 *
 * Stripe records determine amounts, ownership
 * and billing periods.
 *
 * This module does not independently charge customer cards.
 * ============================================================================
 */

import {
  PROGRAM_RULES,
} from "./program-rules.js";


/* ============================================================================
   INTERNAL UTILITIES
============================================================================ */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


const text = value =>

  typeof value === "string"

    ? value.trim()

    : "";


const objectId = value =>

  text(

    typeof value === "object" && value

      ? value.id

      : value

  );


/* ============================================================================
   PAYMENT LEDGER ERROR
============================================================================ */

export class PaymentLedgerError extends Error {

  constructor(status, code, message) {

    super(message);

    this.name = "PaymentLedgerError";

    this.status = status;

    this.code = code;

  }

}


function problem(status, code, message) {

  return new PaymentLedgerError(

    status,

    code,

    message

  );

}


function unavailable() {

  return problem(

    503,

    "PAYMENT_LEDGER_UNAVAILABLE",

    "Payment accounting is temporarily unavailable."

  );

}


function review(

  message = "This payment requires accounting review."

) {

  return problem(

    409,

    "PAYMENT_REQUIRES_REVIEW",

    message

  );

}


/* ============================================================================
   MEMBER ID VALIDATION
============================================================================ */

function memberId(value) {

  const id = text(value);

  if (!UUID.test(id)) {

    throw problem(

      400,

      "INVALID_MEMBER_ID",

      "A valid member ID is required."

    );

  }

  return id.toLowerCase();

}


/* ============================================================================
   STRIPE IDENTIFIER VALIDATION
============================================================================ */

function stripeId(value, prefix) {

  const id = objectId(value);

  if (

    !id.startsWith(prefix) ||

    !/^[A-Za-z0-9_]+$/.test(id) ||

    id.length > 200

  ) {

    throw problem(

      400,

      "INVALID_PAYMENT_IDENTIFIER",

      "A valid payment identifier is required."

    );

  }

  return id;

}


/* ============================================================================
   INTEGER CENTS VALIDATION
============================================================================ */

function cents(value) {

  return (

    Number.isSafeInteger(value) &&

    value >= 0

  );

}


/* ============================================================================
   PROVIDER TIMESTAMP VALIDATION
============================================================================ */

function timestamp(value) {

  if (

    !Number.isSafeInteger(value) ||

    value <= 0 ||

    !Number.isFinite(

      new Date(value * 1000).getTime()

    )

  ) {

    throw review(

      "The provider payment time could not be verified."

    );

  }

  return new Date(
    value * 1000
  ).toISOString();

}


/* ============================================================================
   SKIPPED PAYMENT RESPONSE
============================================================================ */

function skipped(reason) {

  return Object.freeze({

    recorded: false,

    usable: false,

    skipped: true,

    reason,

  });

}


/* ============================================================================
   SANITIZED PAYMENT RESPONSE
============================================================================ */

function safePayment(row) {

  return Object.freeze({

    id: row.id,

    memberId: row.signup_id,

    paymentKind: row.payment_kind,

    status: row.status,

    currency: row.currency,

    livemode: row.livemode,

    expectedCents:

      Number(row.expected_cents),

    collectedCents:

      Number(row.collected_cents),

    refundedCents:

      Number(row.refunded_cents),

    invoiceId:

      row.stripe_invoice_id || null,

    paymentIntentId:

      row.stripe_payment_intent_id || null,

    paidAt:

      row.paid_at,

  });

}


/* ============================================================================
   ASYNC REQUEST TIMEOUT
============================================================================ */

async function deadline(request, timeoutMs) {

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


/* ============================================================================
   DATABASE ERROR HANDLING
============================================================================ */

function rpcFailure(error) {

  if (

    error?.message ===
      "CLR_PROCESSING_DISABLED"

  ) {

    return problem(

      503,

      "PAYMENT_PROCESSING_DISABLED",

      "New payment accounting is not enabled yet."

    );

  }


  if (

    error?.message ===
      "CLR_STRIPE_MODE_NOT_CONFIGURED_OR_MISMATCHED"

  ) {

    return problem(

      503,

      "PAYMENT_ENVIRONMENT_MISMATCH",

      "The payment environment needs configuration."

    );

  }


  if (

    error?.message ===
      "CLR_LIFETIME_FOUNDER_MUST_NOT_BE_CHARGED_REGULAR_FEES"

  ) {

    return review(

      "A lifetime founder must not receive regular membership charges."

    );

  }


  if (

    error?.code === "23505" ||

    (

      error?.code === "P0001" &&

      text(error.message).startsWith("CLR_")

    )

  ) {

    return review();

  }


  return unavailable();

}


/* ============================================================================
   CREATE PAYMENT LEDGER SERVICE
============================================================================ */

export function createPaymentLedger({

  env = process.env,

  getClient = async () =>

    (
      await import("./supabase-admin.js")
    ).supabaseAdmin,


  getStripe = async key => {

    const {
      default: Stripe,
    } = await import("stripe");


    return new Stripe(key, {

      apiVersion: "2025-02-24.acacia",

      timeout: 8000,

      maxNetworkRetries: 0,

    });

  },


  now = () => Date.now(),

  timeoutMs = 8000,

} = {}) {


  /* ==========================================================================
     TIMEOUT CONFIGURATION
  ========================================================================== */

  if (

    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000

  ) {

    throw new TypeError(
      "Invalid ledger timeout."
    );

  }


  /* ==========================================================================
     CURRENT SERVER TIME
  ========================================================================== */

  function currentTime() {

    const value = now();

    if (!Number.isFinite(value)) {

      throw unavailable();

    }

    return value;

  }


  /* ==========================================================================
     DATABASE READ
  ========================================================================== */

  async function read(query) {

    const result = await deadline(

      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      ),

      timeoutMs

    );


    if (result.error) {

      throw unavailable();

    }


    return result.data;

  }


  /* ==========================================================================
     DATABASE PROCEDURE EXECUTION
  ========================================================================== */

  async function rpc(
    client,
    name,
    parameters
  ) {

    const result = await deadline(

      client

        .rpc(
          name,
          parameters
        )

        .abortSignal(
          AbortSignal.timeout(timeoutMs)
        ),

      timeoutMs

    );


    if (result.error) {

      throw rpcFailure(result.error);

    }


    if (result.data == null) {

      throw unavailable();

    }


    return result.data;

  }


  /* ==========================================================================
     INITIALIZE STRIPE AND SUPABASE SERVICES
  ========================================================================== */

  async function services() {

    const client = await deadline(

      getClient(),

      timeoutMs

    );


    const key = text(
      env.STRIPE_SECRET_KEY
    );


    const match =
      /^(?:sk|rk)_(test|live)_.+$/.exec(key);


    if (!match) {

      throw problem(

        503,

        "PAYMENT_STRIPE_NOT_CONFIGURED",

        "Stripe payment verification needs configuration."

      );

    }


    const config = await read(

      client

        .from("clr_program_configuration")

        .select("expected_stripe_livemode")

        .eq("id", 1)

        .maybeSingle()

    );


    const livemode =
      match[1] === "live";


    if (

      typeof config?.expected_stripe_livemode !==
        "boolean" ||

      config.expected_stripe_livemode !== livemode

    ) {

      throw problem(

        503,

        "PAYMENT_ENVIRONMENT_MISMATCH",

        "The Stripe key and database payment environment must match."

      );

    }


    return {

      client,

      stripe:

        await deadline(

          getStripe(key),

          timeoutMs

        ),

      livemode,

    };

  }


  /* ==========================================================================
     LOAD MEMBER
  ========================================================================== */

  async function loadMember(client, id) {

    const member = await read(

      client

        .from("signups")

        .select("*")

        .eq("id", id)

        .maybeSingle()

    );


    if (!member || member.id !== id) {

      throw problem(

        404,

        "PAYMENT_MEMBER_NOT_FOUND",

        "Member not found."

      );

    }


    return member;

  }


  /* ==========================================================================
     STRIPE METADATA VERIFICATION
  ========================================================================== */

  function verifyMetadata(metadata, id) {

    const values = [

      metadata?.signup_id,

      metadata?.member_id,

    ].filter(

      value =>
        value != null &&
        value !== ""

    );


    if (

      values.some(
        value => value !== id
      )

    ) {

      throw review(

        "The provider member identity does not match this account."

      );

    }


    return values.length > 0;

  }


  /* ==========================================================================
     VERIFY PAYMENT OWNERSHIP
  ========================================================================== */

  async function verifyOwner(
    svc,
    invoice,
    member
  ) {

    const customerId = stripeId(

      invoice.customer,

      "cus_"

    );


    if (

      text(member.stripe_customer_id) &&

      member.stripe_customer_id !== customerId

    ) {

      throw review(

        "The invoice belongs to a different Stripe customer."

      );

    }


    const customer = await deadline(

      svc.stripe.customers.retrieve(
        customerId
      ),

      timeoutMs

    );


    if (

      customer.deleted === true ||

      customer.livemode !== svc.livemode ||

      customer.id !== customerId

    ) {

      throw review();

    }


    const customerBound = verifyMetadata(

      customer.metadata,

      member.id

    );


    let bound = verifyMetadata(

      invoice.metadata,

      member.id

    );


    bound = verifyMetadata(

      invoice.subscription_details?.metadata,

      member.id

    ) || bound;


    bound = verifyMetadata(

      invoice.parent
        ?.subscription_details
        ?.metadata,

      member.id

    ) || bound;


    const subscriptionId = objectId(

      invoice.subscription ||

      invoice.parent
        ?.subscription_details
        ?.subscription

    );


    if (subscriptionId) {

      const subscription = await deadline(

        svc.stripe.subscriptions.retrieve(

          stripeId(
            subscriptionId,
            "sub_"
          )

        ),

        timeoutMs

      );


      if (

        subscription.id !== subscriptionId ||

        subscription.livemode !== svc.livemode ||

        objectId(subscription.customer) !== customerId

      ) {

        throw review();

      }


      bound = verifyMetadata(

        subscription.metadata,

        member.id

      ) || bound;

    }


    if (

      !customerBound &&

      !text(member.stripe_customer_id)

    ) {

      throw review(

        "The Stripe customer is not linked to this member."

      );

    }


    if (!bound) {

      throw review(

        "The membership invoice is missing its server-created member reference."

      );

    }

  }


  /* ==========================================================================
     RETRIEVE ALL STRIPE INVOICE LINE ITEMS
  ========================================================================== */

  async function invoiceLines(stripe, id) {

    const result = [];

    const seen = new Set();

    let cursor;


    for (

      let page = 0;

      page < 10;

      page += 1

    ) {

      const list = await deadline(

        stripe.invoices.listLineItems(

          id,

          {

            limit: 100,

            ...(cursor

              ? {
                  starting_after: cursor,
                }

              : {}),

          }

        ),

        timeoutMs

      );


      if (

        !Array.isArray(list.data) ||

        typeof list.has_more !== "boolean"

      ) {

        throw review();

      }


      for (const line of list.data) {

        if (

          !line.id ||

          seen.has(line.id)

        ) {

          throw review(

            "Invoice line pagination is inconsistent."

          );

        }


        seen.add(line.id);

        result.push(line);

      }


      if (!list.has_more) {

        return result;

      }


      if (!list.data.length) {

        throw review();

      }


      cursor =
        list.data[list.data.length - 1].id;

    }


    throw review(

      "This invoice needs review because it exceeds the supported line count."

    );

  }


  /* ==========================================================================
     VERIFY MONTHLY BILLING PERIOD
  ========================================================================== */

  function billingPeriod(line) {

    const start = line.period?.start;

    const end = line.period?.end;


    timestamp(start);

    timestamp(end);


    const date =
      new Date(start * 1000);


    const expectedEnd =
      new Date(start * 1000);


    expectedEnd.setUTCMonth(

      expectedEnd.getUTCMonth() + 1

    );


    if (

      date.getUTCDate() !==
        PROGRAM_RULES.regular.monthlyBillingDay ||

      expectedEnd.getTime() !== end * 1000

    ) {

      throw review(

        "A membership line must represent one monthly billing period starting on the 10th."

      );

    }


    return date.toISOString().slice(0, 10);

  }


  /* ==========================================================================
     CLASSIFY VERIFIED STRIPE INVOICE

     initial_membership = $45
     enrollment         = $25
     monthly            = $20
     arrears            = multiple $20 periods
  ========================================================================== */

  async function classify(
    svc,
    invoice,
    total
  ) {

    const invoiceId = invoice.id;


    const first = text(
      env.CARDLEO_FIRST_MONTH_PRICE_ID
    );


    const rules =
      PROGRAM_RULES.regular;


    const enrollmentPrice = text(
      env.CARDLEO_ACTIVATION_PRICE_ID
    );


    const monthlyPrice = text(
      env.CARDLEO_MONTHLY_PRICE_ID
    );


    /* Validate configured price IDs */

    if (

      !/^price_[A-Za-z0-9_]+$/.test(
        enrollmentPrice
      ) ||

      !/^price_[A-Za-z0-9_]+$/.test(
        monthlyPrice
      ) ||

      enrollmentPrice === monthlyPrice ||

      (

        first &&

        (

          !/^price_[A-Za-z0-9_]+$/.test(first) ||

          first === enrollmentPrice ||

          first === monthlyPrice

        )

      )

    ) {

      throw problem(

        503,

        "MEMBERSHIP_PRICES_NOT_CONFIGURED",

        "Check the regular membership Stripe price IDs."

      );

    }


    const lines = await invoiceLines(

      svc.stripe,

      invoiceId

    );


    const priceIds = lines.map(

      line => objectId(

        line.price ||

        line.pricing?.price_details?.price

      )

    );


    /* Ignore invoices unrelated to regular membership */

    if (

      !priceIds.some(

        id =>

          id === enrollmentPrice ||

          id === monthlyPrice ||

          (first && id === first)

      )

    ) {

      return null;

    }


    const periods = [];

    const checkedPrices = new Set();

    let enrollmentCount = 0;

    let firstCount = 0;

    let trialCount = 0;

    let sum = 0;


    /* Verify every invoice line */

    for (

      let i = 0;

      i < lines.length;

      i += 1

    ) {

      const line = lines[i];

      const priceId = priceIds[i];


      if (

        !cents(line.amount) ||

        line.currency !== PROGRAM_RULES.currency ||

        line.livemode !== svc.livemode

      ) {

        throw review();

      }


      sum += line.amount;


      if (

        priceId !== enrollmentPrice &&

        priceId !== monthlyPrice &&

        (!first || priceId !== first)

      ) {

        throw review(

          "Membership invoices cannot mix unrelated products."

        );

      }


      /* Prevent prorated membership allocations */

      if (

        line.proration === true ||

        line.parent
          ?.subscription_item_details
          ?.proration === true ||

        line.parent
          ?.invoice_item_details
          ?.proration === true

      ) {

        throw review(

          "Prorated membership invoices need review."

        );

      }


      /* Retrieve and verify Stripe price */

      if (!checkedPrices.has(priceId)) {

        const price = await deadline(

          svc.stripe.prices.retrieve(
            priceId
          ),

          timeoutMs

        );


        const monthly =
          priceId === monthlyPrice;


        if (

          price.id !== priceId ||

          price.currency !== PROGRAM_RULES.currency ||

          price.livemode !== svc.livemode ||

          price.billing_scheme !== "per_unit" ||

          price.unit_amount !== (

            monthly || priceId === first

              ? PROGRAM_RULES.regular.monthlyCents

              : PROGRAM_RULES.regular.enrollmentCents

          ) ||

          (

            monthly

              ? (

                  price.type !== "recurring" ||

                  price.recurring?.interval !== "month" ||

                  price.recurring?.interval_count !== 1

                )

              : (

                  price.type !== "one_time" ||

                  price.recurring != null

                )

          )

        ) {

          throw review(

            "The invoice price does not match the membership rules."

          );

        }


        checkedPrices.add(priceId);

      }


      if (line.quantity !== 1) {

        throw review(

          "Membership invoice quantities need review."

        );

      }


      /* Zero-dollar recurring subscription trial line */

      if (

        line.amount === 0 &&

        priceId === monthlyPrice

      ) {

        if (++trialCount > 1) {

          throw review();

        }

        continue;

      }


      /* $25 activation */

      if (priceId === enrollmentPrice) {

        if (

          line.amount !==
            PROGRAM_RULES.regular.enrollmentCents

        ) {

          throw review();

        }

        enrollmentCount += 1;

      }


      /* $20 first month */

      else if (priceId === first) {

        if (

          line.amount !== rules.firstMonthCents

        ) {

          throw review();

        }

        firstCount += 1;

      }


      /* $20 recurring membership */

      else {

        if (

          line.amount !==
            PROGRAM_RULES.regular.monthlyCents

        ) {

          throw review();

        }


        periods.push(
          billingPeriod(line)
        );

      }

    }


    /* Verify total invoice amounts */

    if (

      sum !== total ||

      enrollmentCount > 1 ||

      (enrollmentCount && periods.length) ||

      new Set(periods).size !== periods.length

    ) {

      throw review(

        "The invoice must contain enrollment alone or distinct paid monthly periods."

      );

    }


    /* ========================================================================
       INITIAL $45 REGULAR MEMBERSHIP

       Migration 012 permits one-time referral commissions
       only for this payment classification.
    ======================================================================== */

    if (firstCount) {

      if (

        firstCount !== 1 ||

        enrollmentCount !== 1 ||

        periods.length ||

        total !== 4500 ||

        total !== rules.initialChargeCents ||

        invoice.billing_reason !== "subscription_create" ||

        !objectId(

          invoice.subscription ||

          invoice.parent
            ?.subscription_details
            ?.subscription

        )

      ) {

        throw review(

          "Invalid initial membership invoice."

        );

      }


      const paid = timestamp(

        invoice.status_transitions?.paid_at

      );


      const parts = new Intl.DateTimeFormat(

        "en-US",

        {

          timeZone: "America/New_York",

          year: "numeric",

          month: "2-digit",

        }

      ).formatToParts(new Date(paid));


      const part = key =>

        parts.find(

          p => p.type === key

        ).value;


      return {

        kind: "initial_membership",

        periods: [

          part("year") +

          "-" +

          part("month") +

          "-10",

        ],

      };

    }


    /* Legacy activation-only payment */

    if (enrollmentCount === 1) {

      return {

        kind: "enrollment",

        periods: [],

      };

    }


    if (!periods.length) {

      throw review();

    }


    /* Monthly renewals and arrears */

    return {

      kind:

        periods.length === 1

          ? "monthly"

          : "arrears",

      periods: periods.sort(),

    };

  }


  /* ==========================================================================
     VERIFY STRIPE PAYMENT INTENT AND CHARGE
  ========================================================================== */

  async function verifiedCharge(

    svc,

    intentId,

    expectedCents,

    customerId,

    invoiceId = null

  ) {

    const intent = await deadline(

      svc.stripe.paymentIntents.retrieve(

        intentId,

        {
          expand: ["latest_charge"],
        }

      ),

      timeoutMs

    );


    if (

      intent.id !== intentId ||

      intent.object !== "payment_intent" ||

      intent.livemode !== svc.livemode ||

      intent.status !== "succeeded" ||

      intent.currency !== PROGRAM_RULES.currency ||

      intent.amount !== expectedCents ||

      intent.amount_received !== expectedCents ||

      objectId(intent.customer) !== customerId

    ) {

      throw review(

        "The invoice payment was not fully collected from the expected customer."

      );

    }


    const charge =

      typeof intent.latest_charge === "string"

        ? await deadline(

            svc.stripe.charges.retrieve(

              stripeId(

                intent.latest_charge,

                "ch_"

              )

            ),

            timeoutMs

          )

        : intent.latest_charge;


    if (

      !charge ||

      charge.object !== "charge" ||

      charge.livemode !== svc.livemode ||

      objectId(charge.payment_intent) !== intentId ||

      objectId(charge.customer) !== customerId ||

      (

        invoiceId &&

        objectId(charge.invoice) !== invoiceId

      ) ||

      charge.currency !== PROGRAM_RULES.currency ||

      charge.amount !== expectedCents ||

      charge.amount_captured !== expectedCents ||

      charge.paid !== true ||

      charge.captured !== true ||

      !cents(charge.amount_refunded) ||

      charge.amount_refunded > expectedCents ||

      typeof charge.disputed !== "boolean"

    ) {

      throw review(

        "The invoice charge could not be verified."

      );

    }


    return charge;

  }


  /* ==========================================================================
     FIND EXISTING PAYMENT
  ========================================================================== */

  async function existingPayment(

    client,

    owner,

    key,

    value

  ) {

    const row = await read(

      client

        .from("clr_payments")

        .select("*")

        .eq(key, value)

        .maybeSingle()

    );


    if (

      row &&

      row.signup_id !== owner

    ) {

      throw review(

        "This ledger payment belongs to another member."

      );

    }


    return row;

  }


  /* ==========================================================================
     SYNCHRONIZE REFUNDS AND DISPUTES
  ========================================================================== */

  async function syncReversal(

    svc,

    row,

    charge,

    suppliedDispute = null

  ) {


    /* Confirmed refund */

    if (charge.amount_refunded > 0) {

      const data = await rpc(

        svc.client,

        "clr_record_payment_reversal",

        {

          p_payment_id: row.id,

          p_idempotency_key:

            `stripe:refund-total:${charge.id}:${charge.amount_refunded}`,

          p_kind: "refund",

          p_total_refunded_cents:

            charge.amount_refunded,

        }

      );


      return {

        row: data.payment,

        requiresReview: true,

      };

    }


    /* Disputed charge */

    if (charge.disputed === true) {

      if (

        row.status !== "paid" &&

        row.status !== "disputed"

      ) {

        return {

          row,

          requiresReview: true,

        };

      }


      let disputes;


      if (suppliedDispute) {

        disputes = [suppliedDispute];

      } else {

        const list = await deadline(

          svc.stripe.disputes.list({

            charge: charge.id,

            limit: 100,

          }),

          timeoutMs

        );


        if (

          !Array.isArray(list.data) ||

          list.has_more !== false

        ) {

          throw review();

        }


        disputes = list.data;

      }


      const active = disputes.filter(

        dispute =>

          [

            "needs_response",

            "under_review",

            "lost",

          ].includes(dispute.status)

      );


      if (!active.length) {

        return {

          row,

          requiresReview: true,

        };

      }


      if (active.length !== 1) {

        throw review(

          "Multiple dispute records need reconciliation."

        );

      }


      const dispute = active[0];


      if (

        dispute.object !== "dispute" ||

        dispute.livemode !== svc.livemode ||

        objectId(dispute.charge) !== charge.id ||

        objectId(dispute.payment_intent) !==
          objectId(charge.payment_intent) ||

        dispute.currency !== row.currency ||

        dispute.amount !==
          Number(row.collected_cents)

      ) {

        throw review(

          "Partial or mismatched disputes require manual reconciliation before payout."

        );

      }


      const data = await rpc(

        svc.client,

        "clr_record_payment_reversal",

        {

          p_payment_id: row.id,

          p_idempotency_key:

            `stripe:disputed-charge:${charge.id}`,

          p_kind: "dispute",

          p_total_refunded_cents: 0,

        }

      );


      return {

        row: data.payment,

        requiresReview: true,

      };

    }


    return {

      row,

      requiresReview:

        row.status !== "paid" ||

        Number(row.refunded_cents) > 0,

    };

  }


  /* ==========================================================================
     RECORD VERIFIED MEMBERSHIP INVOICE
  ========================================================================== */

  async function recordInvoice(

    svc,

    owner,

    invoiceId

  ) {

    const member = await loadMember(

      svc.client,

      owner

    );


    const invoice = await deadline(

      svc.stripe.invoices.retrieve(invoiceId),

      timeoutMs

    );


    if (

      invoice.id !== invoiceId ||

      invoice.object !== "invoice" ||

      invoice.livemode !== svc.livemode ||

      invoice.currency !== PROGRAM_RULES.currency

    ) {

      throw review();

    }


    await verifyOwner(

      svc,

      invoice,

      member

    );


    /* Unpaid invoices cannot generate rewards */

    if (

      invoice.status !== "paid" ||

      invoice.paid === false

    ) {

      return skipped("INVOICE_NOT_PAID");

    }


    if (!cents(invoice.amount_paid)) {

      throw review();

    }


    /* Ignore zero-dollar invoices */

    if (invoice.amount_paid === 0) {

      return skipped("ZERO_VALUE_INVOICE");

    }


    /* Prevent unsupported payment adjustments */

    if (

      invoice.paid_out_of_band === true ||

      invoice.amount_remaining !== 0 ||

      invoice.amount_due !== invoice.amount_paid ||

      invoice.total !== invoice.amount_paid ||

      Number(

        invoice.pre_payment_credit_notes_amount || 0

      ) > 0 ||

      Number(

        invoice.post_payment_credit_notes_amount || 0

      ) > 0

    ) {

      throw review(

        "Credits, out-of-band payments or adjusted invoices need reconciliation."

      );

    }


    /* Determine payment type */

    const classification = await classify(

      svc,

      invoice,

      invoice.amount_paid

    );


    if (!classification) {

      return skipped("UNRELATED_INVOICE");

    }


    const paidAt = timestamp(

      invoice.status_transitions?.paid_at

    );


    if (

      Date.parse(paidAt) >
        currentTime() + 300000

    ) {

      throw review();

    }


    const intentId = stripeId(

      invoice.payment_intent,

      "pi_"

    );


    const charge = await verifiedCharge(

      svc,

      intentId,

      invoice.amount_paid,

      stripeId(
        invoice.customer,
        "cus_"
      ),

      invoiceId

    );


    /* ========================================================================
       DUPLICATE PAYMENT PROTECTION
    ======================================================================== */

    let row = await existingPayment(

      svc.client,

      owner,

      "stripe_invoice_id",

      invoiceId

    );


    let duplicate = Boolean(row);


    if (row) {

      if (

        row.payment_kind !== classification.kind ||

        Number(row.collected_cents) !==
          invoice.amount_paid ||

        row.currency !== invoice.currency ||

        row.livemode !== svc.livemode ||

        row.stripe_payment_intent_id !== intentId

      ) {

        throw review(

          "Invoice replay conflicts with the recorded payment."

        );

      }


      const allocations = await read(

        svc.client

          .from("clr_monthly_allocations")

          .select("billing_period_start")

          .eq("payment_id", row.id)

      );


      if (

        !Array.isArray(allocations) ||

        JSON.stringify(

          allocations

            .map(

              allocation =>
                allocation.billing_period_start

            )

            .sort()

        ) !==

        JSON.stringify(
          classification.periods
        )

      ) {

        throw review(

          "Invoice replay conflicts with the recorded billing periods."

        );

      }

    }


    /* ========================================================================
       NEW VERIFIED MEMBERSHIP PAYMENT

       Migration 012 processes:

       initial_membership
         $7 direct
         $1 second level
         $2 Founder Pool
         $35 Card Leo including activation

       monthly / arrears
         $0 direct
         $0 second level
         $2 Founder Pool per period
         $18 Card Leo per period
    ======================================================================== */

    else {

      const data = await rpc(

        svc.client,

        "clr_post_membership_payment",

        {

          p_signup_id:

            owner,

          p_payment_kind:

            classification.kind,

          p_collected_cents:

            invoice.amount_paid,

          p_currency:

            invoice.currency,

          p_livemode:

            invoice.livemode,

          p_invoice_id:

            invoice.id,

          p_payment_intent_id:

            intentId,

          p_checkout_session_id:

            null,

          p_paid_at:

            paidAt,

          p_period_starts:

            classification.periods.length

              ? classification.periods

              : null,

        }

      );


      row = data.payment;

      duplicate = data.duplicate === true;

    }


    /* Synchronize provider reversals */

    const synced = await syncReversal(

      svc,

      row,

      charge

    );


    return Object.freeze({

      recorded: true,

      skipped: false,

      duplicate,


      usable:

        synced.row.status === "paid" &&

        Number(
          synced.row.refunded_cents
        ) === 0 &&

        !synced.requiresReview,


      requiresReview:

        synced.requiresReview,


      payment:

        safePayment(synced.row),


      billingPeriodStarts:

        Object.freeze([

          ...classification.periods,

        ]),

    });

  }


  /* ==========================================================================
     SAFE OPERATION WRAPPER
  ========================================================================== */

  function safe(operation) {

    return async (...args) => {

      try {

        return await operation(...args);

      } catch (error) {

        if (

          error instanceof PaymentLedgerError

        ) {

          throw error;

        }


        if (

          error?.code === "resource_missing"

        ) {

          throw problem(

            404,

            "STRIPE_PAYMENT_NOT_FOUND",

            "The provider payment could not be found."

          );

        }


        throw unavailable();

      }

    };

  }


  /* ==========================================================================
     PUBLIC METHOD — RECORD PAID INVOICE
  ========================================================================== */

  const recordPaidInvoice = safe(

    async ({

      memberId: owner,

      invoiceId,

    }) => {

      const id = memberId(owner);


      const key = stripeId(

        invoiceId,

        "in_"

      );


      return recordInvoice(

        await services(),

        id,

        key

      );

    }

  );


  /* ==========================================================================
     PUBLIC METHOD — RECORD PAID CHECKOUT SESSION
  ========================================================================== */

  const recordPaidCheckoutSession = safe(

    async ({

      memberId: owner,

      checkoutSessionId,

    }) => {

      const id = memberId(owner);


      const sessionId = stripeId(

        checkoutSessionId,

        "cs_"

      );


      const svc = await services();


      const session = await deadline(

        svc.stripe.checkout.sessions.retrieve(
          sessionId
        ),

        timeoutMs

      );


      if (

        session.id !== sessionId ||

        session.object !== "checkout.session" ||

        session.livemode !== svc.livemode ||

        session.client_reference_id !== id ||

        session.mode !== "subscription" ||

        session.currency !== PROGRAM_RULES.currency ||

        !verifyMetadata(session.metadata, id) ||

        session.metadata?.cardleo_membership_type ===
          "founder"

      ) {

        throw review(

          "This checkout is not the member's regular membership checkout."

        );

      }


      if (

        session.status !== "complete" ||

        session.payment_status !== "paid"

      ) {

        return skipped("CHECKOUT_NOT_PAID");

      }


      return recordInvoice(

        svc,

        id,

        stripeId(
          session.invoice,
          "in_"
        )

      );

    }

  );


  /* ==========================================================================
     FIND ORIGINAL CHARGE AND PAYMENT
  ========================================================================== */

  async function chargeAndPayment(

    svc,

    owner,

    chargeId

  ) {

    const charge = await deadline(

      svc.stripe.charges.retrieve(chargeId),

      timeoutMs

    );


    if (

      charge.id !== chargeId ||

      charge.object !== "charge" ||

      charge.livemode !== svc.livemode ||

      charge.currency !== PROGRAM_RULES.currency ||

      !cents(charge.amount_captured) ||

      !cents(charge.amount_refunded) ||

      charge.amount_refunded >
        charge.amount_captured

    ) {

      throw review();

    }


    const intentId = stripeId(

      charge.payment_intent,

      "pi_"

    );


    let row = await existingPayment(

      svc.client,

      owner,

      "stripe_payment_intent_id",

      intentId

    );


    if (

      !row &&

      objectId(charge.invoice)

    ) {

      await recordInvoice(

        svc,

        owner,

        stripeId(
          charge.invoice,
          "in_"
        )

      );


      row = await existingPayment(

        svc.client,

        owner,

        "stripe_payment_intent_id",

        intentId

      );

    }


    if (!row) {

      throw review(

        "The original payment must be reconciled before its reversal can be recorded."

      );

    }


    if (

      row.livemode !== svc.livemode ||

      row.currency !== charge.currency ||

      Number(row.collected_cents) !==
        charge.amount_captured ||

      charge.paid !== true ||

      charge.captured !== true

    ) {

      throw review();

    }


    return {

      charge,

      row,

    };

  }


  /* ==========================================================================
     PUBLIC METHOD — RECORD CHARGE REFUND
  ========================================================================== */

  const recordChargeRefund = safe(

    async ({

      memberId: owner,

      chargeId,

    }) => {

      const id = memberId(owner);


      const chargeKey = stripeId(

        chargeId,

        "ch_"

      );


      const svc = await services();


      const {

        charge,

        row,

      } = await chargeAndPayment(

        svc,

        id,

        chargeKey

      );


      if (charge.amount_refunded === 0) {

        return skipped(
          "NO_CONFIRMED_REFUND"
        );

      }


      const synced = await syncReversal(

        svc,

        row,

        charge

      );


      return Object.freeze({

        recorded: true,

        usable: false,

        requiresReview: true,

        payment: safePayment(
          synced.row
        ),

      });

    }

  );


  /* ==========================================================================
     PUBLIC METHOD — RECORD STRIPE DISPUTE
  ========================================================================== */

  const recordDispute = safe(

    async ({

      memberId: owner,

      disputeId,

    }) => {

      const id = memberId(owner);


      const disputeKey = stripeId(

        disputeId,

        "dp_"

      );


      const svc = await services();


      const dispute = await deadline(

        svc.stripe.disputes.retrieve(
          disputeKey
        ),

        timeoutMs

      );


      if (

        dispute.id !== disputeKey ||

        dispute.object !== "dispute" ||

        dispute.livemode !== svc.livemode ||

        dispute.currency !== PROGRAM_RULES.currency

      ) {

        throw review();

      }


      const {

        charge,

        row,

      } = await chargeAndPayment(

        svc,

        id,

        stripeId(
          dispute.charge,
          "ch_"
        )

      );


      if (

        objectId(dispute.payment_intent) !==

        objectId(charge.payment_intent)

      ) {

        throw review();

      }


      if (

        ![

          "needs_response",

          "under_review",

          "lost",

        ].includes(dispute.status)

      ) {

        return Object.freeze({

          recorded: false,

          usable: false,

          requiresReview: true,

          reason:
            "DISPUTE_STATUS_REQUIRES_REVIEW",

          payment:
            safePayment(row),

        });

      }


      if (charge.disputed !== true) {

        throw review();

      }


      const synced = await syncReversal(

        svc,

        row,

        charge,

        dispute

      );


      return Object.freeze({

        recorded: true,

        usable: false,

        requiresReview: true,

        payment:

          safePayment(synced.row),

      });

    }

  );


  /* ==========================================================================
     PUBLIC METHOD — GET PAYMENT LEDGER ENTRY
  ========================================================================== */

  const getPaymentLedgerEntry = safe(

    async ({

      memberId: owner,

      paymentId,

    }) => {

      const id = memberId(owner);


      const key = memberId(paymentId);


      const client = await deadline(

        getClient(),

        timeoutMs

      );


      const row = await existingPayment(

        client,

        id,

        "id",

        key

      );


      return row

        ? safePayment(row)

        : null;

    }

  );


  /* ==========================================================================
     RETURN PAYMENT LEDGER SERVICE
  ========================================================================== */

  return Object.freeze({

    recordPaidInvoice,

    recordPaidCheckoutSession,

    recordChargeRefund,

    recordDispute,

    getPaymentLedgerEntry,

  });

}


/* ============================================================================
   DEFAULT PAYMENT LEDGER INSTANCE
============================================================================ */

const defaultLedger =
  createPaymentLedger();


/* ============================================================================
   NAMED EXPORTS
============================================================================ */

export const recordPaidInvoice =
  defaultLedger.recordPaidInvoice;


export const recordPaidCheckoutSession =
  defaultLedger.recordPaidCheckoutSession;


export const recordChargeRefund =
  defaultLedger.recordChargeRefund;


export const recordDispute =
  defaultLedger.recordDispute;


export const getPaymentLedgerEntry =
  defaultLedger.getPaymentLedgerEntry;


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default defaultLedger; 