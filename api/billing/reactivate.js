/**
 * Card Leo Rewards — File 41: regular membership arrears review.
 *
 * POST /api/billing/reactivate
 * Body: {}
 *
 * Returns existing, owned Stripe invoice payment links.
 *
 * This endpoint never:
 * - Creates an invoice, checkout, subscription, or card charge.
 * - Charges enrollment again.
 * - Adds a separate reactivation fee.
 * - Changes membership status.
 * - Changes referral relationships.
 * - Changes Access records or rewards.
 *
 * File 19 verifies collected payments and outstanding invoices before
 * restoring membership eligibility.
 *
 * Cancelled subscriptions, missing enrollment proof, and ambiguous
 * invoices require billing review instead of a replacement charge.
 */

import { applyRateLimit } from "../../lib/rate-limit.js";
import { PROGRAM_RULES } from "../../lib/program-rules.js";

const text = (value) =>
  typeof value === "string" ? value.trim() : "";

const objectId = (value) =>
  text(
    value && typeof value === "object"
      ? value.id
      : value
  );

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cents = (value) =>
  Number.isSafeInteger(value) && value >= 0;

class ReactivationError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "ReactivationError";
    this.status = status;
    this.code = code;
  }
}

const failure = (status, code, message) =>
  new ReactivationError(status, code, message);

const unavailable = () =>
  failure(
    503,
    "REACTIVATION_UNAVAILABLE",
    "Billing verification is temporarily unavailable. Please try again or contact support."
  );

const review = () =>
  failure(
    409,
    "REACTIVATION_REVIEW_REQUIRED",
    "Your existing billing records need review. Use Manage Billing or contact support; do not pay enrollment again."
  );

const founderReview = () =>
  failure(
    409,
    "FOUNDER_REACTIVATION_NOT_REQUIRED",
    "Founders do not pay regular enrollment or monthly membership fees. Review your founder membership or contact support."
  );

export function createReactivationHandler({
  env = process.env,

  authenticate = async (req) =>
    (
      await import("../../lib/member-entitlements.js")
    ).getAuthenticatedMember(req),

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  getStripe = async (key) => {
    const { default: Stripe } = await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",
      timeout: 8000,
      maxNetworkRetries: 0,
    });
  },

  rateLimit = (req, res) =>
    applyRateLimit(req, res, {
      prefix: "member-billing-reactivate",
      limit: 10,
      windowMs: 15 * 60 * 1000,
      includeMethod: true,
    }),

  now = () => Date.now(),

  timeoutMs = 10000,
  requestTimeoutMs = 35000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000 ||
    !Number.isInteger(requestTimeoutMs) ||
    requestTimeoutMs < timeoutMs ||
    requestTimeoutMs > 60000
  ) {
    throw new TypeError("Invalid reactivation timeout.");
  }

  function assertContext(context, owner = null) {
    const e = context?.entitlements;

    if (
      !UUID.test(context?.member?.id || "") ||
      (owner && context.member.id !== owner) ||
      !e ||
      !["regular", "founder"].includes(e.membershipType) ||
      [
        "membershipActive",
        "canAccessPortal",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some((key) => typeof e[key] !== "boolean")
    ) {
      throw unavailable();
    }

    if (
      e.membershipType === "founder" ||
      e.isLifetimeFounder
    ) {
      throw founderReview();
    }

    if (!e.requiresMonthlyPayment) {
      throw review();
    }

    if (!e.canAccessPortal) {
      throw failure(
        403,
        "REACTIVATION_ACCOUNT_REVIEW_REQUIRED",
        "Your account needs review before billing can continue. Your referral team remains saved."
      );
    }

    return context.member.id;
  }

  function originFor(req) {
    let configured;

    try {
      configured = new URL(
        text(env.CARDLEO_SITE_URL) ||
        text(env.APP_BASE_URL) ||
        "https://www.cardleorewards.com"
      );
    } catch {
      throw unavailable();
    }

    if (
      configured.protocol !== "https:" ||
      configured.username ||
      configured.password
    ) {
      throw unavailable();
    }

    const origin =
      req.headers?.origin ??
      req.headers?.Origin;

    const fetchSite =
      req.headers?.["sec-fetch-site"] ??
      req.headers?.["Sec-Fetch-Site"];

    if (
      Array.isArray(origin) ||
      Array.isArray(fetchSite) ||
      (
        origin &&
        ![
          configured.origin,
          "https://cardleorewards.com",
          "https://www.cardleorewards.com",
        ].includes(origin)
      ) ||
      (
        !origin &&
        fetchSite !== "same-origin"
      )
    ) {
      throw failure(
        403,
        "ORIGIN_NOT_ALLOWED",
        "Open reactivation from your Card Leo account."
      );
    }
  }

  function checkBody(req) {
    let body = req.body ?? {};

    if (Buffer.isBuffer(body)) {
      body = body.toString("utf8");
    }

    if (typeof body === "string") {
      if (Buffer.byteLength(body) > 2048) {
        throw failure(
          400,
          "INVALID_REACTIVATION_REQUEST",
          "Send an empty JSON object."
        );
      }

      try {
        body = JSON.parse(body);
      } catch {
        throw failure(
          400,
          "INVALID_REACTIVATION_REQUEST",
          "Send an empty JSON object."
        );
      }
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length
    ) {
      throw failure(
        400,
        "INVALID_REACTIVATION_REQUEST",
        "Send an empty JSON object. Member identity and amounts are verified on the server."
      );
    }
  }

  function metadataMatches(metadata, owner) {
    const ids = [
      metadata?.signup_id,
      metadata?.member_id,
    ].filter(
      (value) => value != null && value !== ""
    );

    if (ids.some((id) => id !== owner)) {
      throw review();
    }

    return ids.length > 0;
  }

  function periodFor(line, currentTime) {
    const start = line.period?.start;
    const end = line.period?.end;

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start <= 0 ||
      end <= start ||
      start * 1000 > currentTime
    ) {
      throw review();
    }

    const date = new Date(start * 1000);
    const expectedEnd = new Date(start * 1000);

    if (!Number.isFinite(date.getTime())) {
      throw review();
    }

    expectedEnd.setUTCMonth(
      expectedEnd.getUTCMonth() + 1
    );

    if (
      date.getUTCDate() !==
        PROGRAM_RULES.regular.monthlyBillingDay ||
      expectedEnd.getTime() !== end * 1000
    ) {
      throw review();
    }

    return date.toISOString().slice(0, 10);
  }

  function paymentUrl(value) {
    let url;

    try {
      url = new URL(value);
    } catch {
      throw review();
    }

    if (
      url.protocol !== "https:" ||
      url.hostname !== "invoice.stripe.com" ||
      url.port ||
      url.username ||
      url.password
    ) {
      throw review();
    }

    return url.href;
  }

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.setHeader("Vary", "Cookie, Authorization");

    const fail = (error) =>
      res.status(error.status).json({
        success: false,
        ok: false,
        code: error.code,
        message: error.message,
      });

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

      return fail(
        failure(
          405,
          "METHOD_NOT_ALLOWED",
          "Use POST."
        )
      );
    }

    const deadlineAt =
      Date.now() + requestTimeoutMs;

    async function bounded(task) {
      const remaining = Math.min(
        timeoutMs,
        deadlineAt - Date.now()
      );

      if (remaining <= 0) {
        throw unavailable();
      }

      let timer;

      try {
        return await Promise.race([
          Promise.resolve(task),

          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(unavailable()),
              remaining
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function read(query) {
      const result = await bounded(
        query.abortSignal(
          AbortSignal.timeout(timeoutMs)
        )
      );

      if (result?.error) {
        throw unavailable();
      }

      return result?.data;
    }

    async function pages(
      fetchPage,
      maximumPages = 10
    ) {
      const rows = [];
      const seen = new Set();

      let cursor;

      for (
        let page = 0;
        page < maximumPages;
        page += 1
      ) {
        const list = await bounded(
          fetchPage({
            limit: 100,
            ...(cursor
              ? { starting_after: cursor }
              : {}),
          })
        );

        if (
          !Array.isArray(list?.data) ||
          typeof list.has_more !== "boolean"
        ) {
          throw review();
        }

        for (const row of list.data) {
          if (
            !row?.id ||
            seen.has(row.id)
          ) {
            throw review();
          }

          seen.add(row.id);
          rows.push(row);
        }

        if (!list.has_more) {
          return rows;
        }

        if (!list.data.length) {
          throw review();
        }

        cursor = list.data[list.data.length - 1].id;
      }

      throw review();
    }

    try {
      originFor(req);
      checkBody(req);

      const limited = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) return;

      if (limited?.allowed !== true) {
        throw failure(
          429,
          "RATE_LIMITED",
          "Too many reactivation requests. Please try again later."
        );
      }

      const initial = await bounded(
        authenticate(req)
      );

      const owner = assertContext(initial);

      const client = await bounded(
        getClient()
      );

      const key = text(
        env.STRIPE_SECRET_KEY
      );

      const mode =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      const monthlyPrice = text(
        env.CARDLEO_MONTHLY_PRICE_ID
      );

      if (
        !mode ||
        !/^price_[A-Za-z0-9_]+$/.test(monthlyPrice)
      ) {
        throw failure(
          503,
          "REACTIVATION_NOT_CONFIGURED",
          "The billing environment and monthly price need configuration."
        );
      }

      const live = mode[1] === "live";

      async function snapshot(context) {
        assertContext(context, owner);

        const [
          row,
          config,
          holds,
          founders,
        ] = await Promise.all([
          read(
            client
              .from("signups")
              .select(
                "id,status,payment_status,membership_status,stripe_customer_id,stripe_subscription_id"
              )
              .eq("id", owner)
              .maybeSingle()
          ),

          read(
            client
              .from("clr_program_configuration")
              .select(
                "financial_processing_enabled,expected_stripe_livemode"
              )
              .eq("id", 1)
              .maybeSingle()
          ),

          read(
            client
              .from("clr_founder_reservations")
              .select("id")
              .eq("signup_id", owner)
              .in("status", [
                "held",
                "checkout_created",
                "payment_pending",
                "paid",
              ])
              .limit(1)
          ),

          read(
            client
              .from("clr_founder_memberships")
              .select("signup_id")
              .eq("signup_id", owner)
              .limit(1)
          ),
        ]);

        if (
          row?.id !== owner ||
          !Array.isArray(holds) ||
          !Array.isArray(founders)
        ) {
          throw unavailable();
        }

        if (
          holds.length ||
          founders.length
        ) {
          throw founderReview();
        }

        for (const field of [
          "status",
          "payment_status",
          "membership_status",
        ]) {
          if (
            text(row[field]).toLowerCase() !==
            text(context.member[field]).toLowerCase()
          ) {
            throw unavailable();
          }
        }

        if (
          config?.financial_processing_enabled !== true
        ) {
          throw failure(
            503,
            "REACTIVATION_PROCESSING_DISABLED",
            "Billing processing is not enabled yet. Contact support."
          );
        }

        if (
          typeof config.expected_stripe_livemode !==
            "boolean" ||
          config.expected_stripe_livemode !== live
        ) {
          throw failure(
            503,
            "STRIPE_MODE_MISMATCH",
            "The billing environment needs configuration. Contact support."
          );
        }

        return row;
      }

      const row = await snapshot(initial);

      const customerId = text(
        row.stripe_customer_id
      );

      const subscriptionId = text(
        row.stripe_subscription_id
      );

      if (
        !/^cus_[A-Za-z0-9_]+$/.test(customerId) ||
        !/^sub_[A-Za-z0-9_]+$/.test(subscriptionId)
      ) {
        throw review();
      }

      const [
        customerOwners,
        subscriptionOwners,
        enrollment,
      ] = await Promise.all([
        read(
          client
            .from("signups")
            .select("id")
            .eq("stripe_customer_id", customerId)
            .limit(2)
        ),

        read(
          client
            .from("signups")
            .select("id")
            .eq("stripe_subscription_id", subscriptionId)
            .limit(2)
        ),

        read(
          client
            .from("clr_payments")
            .select(
              "signup_id,status,payment_kind,currency,livemode,expected_cents,collected_cents,refunded_cents"
            )
            .eq("signup_id", owner)
            .eq("payment_kind", "enrollment")
            .eq("status", "paid")
            .limit(2)
        ),
      ]);

      for (const matches of [
        customerOwners,
        subscriptionOwners,
      ]) {
        if (
          !Array.isArray(matches) ||
          matches.length !== 1 ||
          matches[0]?.id !== owner
        ) {
          throw review();
        }
      }

      if (
        !Array.isArray(enrollment) ||
        enrollment.length !== 1 ||
        enrollment[0].signup_id !== owner ||
        enrollment[0].payment_kind !== "enrollment" ||
        enrollment[0].status !== "paid" ||
        enrollment[0].currency !== PROGRAM_RULES.currency ||
        enrollment[0].livemode !== live ||
        enrollment[0].expected_cents !==
          PROGRAM_RULES.regular.enrollmentCents ||
        enrollment[0].collected_cents !==
          PROGRAM_RULES.regular.enrollmentCents ||
        enrollment[0].refunded_cents !== 0
      ) {
        throw review();
      }

      const stripe = await bounded(
        getStripe(key)
      );

      const [
        customer,
        subscription,
        price,
      ] = await Promise.all([
        bounded(
          stripe.customers.retrieve(customerId)
        ),

        bounded(
          stripe.subscriptions.retrieve(subscriptionId)
        ),

        bounded(
          stripe.prices.retrieve(monthlyPrice)
        ),
      ]);

      if (
        customer?.id !== customerId ||
        customer.deleted ||
        customer.livemode !== live ||
        customer.balance !== 0
      ) {
        throw review();
      }

      metadataMatches(
        customer.metadata,
        owner
      );

      function checkSubscription(value) {
        if (
          value?.id !== subscriptionId ||
          objectId(value.customer) !== customerId ||
          value.livemode !== live ||
          !["active", "past_due"].includes(value.status) ||
          value.pause_collection ||
          !metadataMatches(value.metadata, owner) ||
          !Array.isArray(value.items?.data) ||
          value.items.has_more !== false ||
          value.items.data.length !== 1 ||
          objectId(value.items.data[0].price) !==
            monthlyPrice ||
          value.items.data[0].quantity !== 1
        ) {
          throw review();
        }
      }

      checkSubscription(subscription);

      const subscriptions = await pages(
        (params) =>
          stripe.subscriptions.list({
            customer: customerId,
            status: "all",
            ...params,
          })
      );

      if (
        !subscriptions.some(
          (value) => value.id === subscriptionId
        ) ||
        subscriptions.some(
          (value) =>
            objectId(value.customer) !== customerId ||
            value.livemode !== live ||
            (
              value.id !== subscriptionId &&
              ![
                "canceled",
                "incomplete_expired",
              ].includes(value.status)
            )
        )
      ) {
        throw review();
      }

      if (
        price?.id !== monthlyPrice ||
        price.livemode !== live ||
        price.currency !== PROGRAM_RULES.currency ||
        price.unit_amount !==
          PROGRAM_RULES.regular.monthlyCents ||
        price.billing_scheme !== "per_unit" ||
        price.type !== "recurring" ||
        price.recurring?.interval !== "month" ||
        price.recurring.interval_count !== 1
      ) {
        throw review();
      }

      const allInvoices = await pages(
        (params) =>
          stripe.invoices.list({
            customer: customerId,
            subscription: subscriptionId,
            ...params,
          })
      );

      const outstanding = [];
      const periods = new Set();

      let totalCents = 0;

      const currentTime = now();

      if (!Number.isFinite(currentTime)) {
        throw unavailable();
      }

      for (const listed of allInvoices) {
        if (
          !/^in_[A-Za-z0-9_]+$/.test(listed.id)
        ) {
          throw review();
        }

        const invoice = await bounded(
          stripe.invoices.retrieve(listed.id)
        );

        if (
          invoice?.id !== listed.id ||
          invoice.livemode !== live ||
          objectId(invoice.customer) !== customerId ||
          objectId(
            invoice.subscription ||
            invoice.parent?.subscription_details
              ?.subscription
          ) !== subscriptionId
        ) {
          throw review();
        }

        metadataMatches(
          invoice.metadata,
          owner
        );

        metadataMatches(
          invoice.subscription_details?.metadata,
          owner
        );

        metadataMatches(
          invoice.parent?.subscription_details?.metadata,
          owner
        );

        if (invoice.status === "paid") {
          if (
            invoice.paid !== true ||
            invoice.amount_remaining !== 0
          ) {
            throw review();
          }

          continue;
        }

        // Written-off, voided, draft, partial, credited or mixed-product
        // invoices need review instead of a guessed replacement charge.
        if (
          invoice.status !== "open" ||
          invoice.paid !== false ||
          invoice.currency !== PROGRAM_RULES.currency ||
          !cents(invoice.total) ||
          invoice.total <= 0 ||
          invoice.amount_due !== invoice.total ||
          invoice.amount_remaining !== invoice.total ||
          invoice.amount_paid !== 0
        ) {
          throw review();
        }

        const lines = await pages(
          (params) =>
            stripe.invoices.listLineItems(
              invoice.id,
              params
            )
        );

        if (!lines.length) {
          throw review();
        }

        let sum = 0;
        const invoicePeriods = [];

        for (const line of lines) {
          if (
            line.livemode !== live ||
            line.currency !== PROGRAM_RULES.currency ||
            line.quantity !== 1 ||
            objectId(
              line.price ||
              line.pricing?.price_details?.price
            ) !== monthlyPrice ||
            line.amount !==
              PROGRAM_RULES.regular.monthlyCents ||
            line.proration === true ||
            line.parent?.subscription_item_details
              ?.proration === true ||
            line.parent?.invoice_item_details
              ?.proration === true
          ) {
            throw review();
          }

          const period = periodFor(
            line,
            currentTime
          );

          if (periods.has(period)) {
            throw review();
          }

          periods.add(period);
          invoicePeriods.push(period);

          sum += line.amount;
        }

        if (
          sum !== invoice.total ||
          !cents(totalCents + sum)
        ) {
          throw review();
        }

        totalCents += sum;

        outstanding.push({
          invoiceId: invoice.id,
          amountDueCents: sum,
          currency: "USD",

          billingPeriods:
            invoicePeriods.sort(),

          paymentUrl: paymentUrl(
            invoice.hosted_invoice_url
          ),
        });
      }

      // Recheck current membership, founder reservations, configuration
      // and saved billing identity before returning payment destinations.
      const finalContext = await bounded(
        authenticate(req)
      );

      const fresh = await snapshot(
        finalContext
      );

      if (
        fresh.stripe_customer_id !== customerId ||
        fresh.stripe_subscription_id !== subscriptionId
      ) {
        throw review();
      }

      checkSubscription(
        await bounded(
          stripe.subscriptions.retrieve(subscriptionId)
        )
      );

      outstanding.sort(
        (a, b) =>
          a.billingPeriods[0].localeCompare(
            b.billingPeriods[0]
          )
      );

      const active =
        finalContext.entitlements.membershipActive;

      return res.status(200).json({
        success: true,
        ok: true,

        memberId: owner,
        membershipType: "regular",

        action: outstanding.length
          ? "pay_existing_invoices"
          : active
            ? "already_active"
            : "await_membership_verification",

        currency: "USD",

        monthlyAmountCents:
          PROGRAM_RULES.regular.monthlyCents,

        enrollmentChargeCents: 0,
        reactivationFeeCents: 0,

        amountDueCents: totalCents,
        unpaidMonthlyPeriods: periods.size,

        invoices: outstanding,

        canPayExistingInvoices:
          outstanding.length > 0,

        membershipActive: active,

        // Returning payment links never activates membership.
        reactivated: false,

        paymentVerificationPending:
          outstanding.length > 0 || !active,

        teamRelationshipsPreserved: true,
        automaticChargeCreated: false,

        checkedAt:
          new Date(currentTime).toISOString(),

        message: outstanding.length
          ? "Pay each existing monthly invoice shown. No new enrollment or reactivation fee was added. Membership eligibility is restored only after the server verifies payment and all outstanding billing. Your referral team remains saved."
          : active
            ? "Your membership is already active. No reactivation payment was created."
            : "No open payable invoices were found. Membership verification still needs review; no new payment was created. Refresh your status or contact support.",
      });
    } catch (error) {
      if (error?.name === "MemberAccessError") {
        if (error.status === 401) {
          return fail(
            failure(
              401,
              "AUTH_REQUIRED",
              "Please sign in to review reactivation."
            )
          );
        }

        if (error.status === 403) {
          return fail(
            failure(
              403,
              "REACTIVATION_ACCOUNT_REVIEW_REQUIRED",
              "Your account needs review. Your referral team remains saved."
            )
          );
        }
      }

      return fail(
        error instanceof ReactivationError
          ? error
          : unavailable()
      );
    }
  };
}

export default createReactivationHandler();