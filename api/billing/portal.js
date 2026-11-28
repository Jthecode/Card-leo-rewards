/**
 * Companion to File 36: create an owned Stripe billing portal session.
 *
 * POST /api/billing/portal
 *
 * No membership, ledger, payout, or checkout writes.
 * Uses the same Stripe mode configuration as File 18.
 */

import { applyRateLimit } from "../../lib/rate-limit.js";

const text = value =>
  typeof value === "string" ? value.trim() : "";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class BillingPortalError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "BillingPortalError";
    this.status = status;
    this.code = code;
  }
}

const failure = (status, code, message) =>
  new BillingPortalError(status, code, message);

const unavailable = () =>
  failure(
    503,
    "BILLING_PORTAL_UNAVAILABLE",
    "Secure billing is temporarily unavailable. Please try again or contact support."
  );

export function createBillingPortalHandler({
  env = process.env,

  authenticate = async req =>
    (
      await import("../../lib/member-entitlements.js")
    ).getAuthenticatedMember(req),

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  getStripe = async key => {
    const { default: Stripe } = await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",
      timeout: 10000,
      maxNetworkRetries: 0
    });
  },

  rateLimit = (req, res) =>
    applyRateLimit(req, res, {
      prefix: "member-billing-portal",
      limit: 10,
      windowMs: 15 * 60 * 1000,
      includeMethod: true
    }),

  timeoutMs = 12000
} = {}) {
  async function bounded(task) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(task),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(unavailable()),
            timeoutMs
          );
        })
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

  function assertContext(context, owner = null) {
    if (
      !uuid.test(context?.member?.id || "") ||
      (
        owner &&
        context.member.id !== owner
      ) ||
      !["regular", "founder"].includes(
        context?.entitlements?.membershipType
      ) ||
      typeof context.entitlements.isLifetimeFounder !== "boolean" ||
      typeof context.entitlements.canAccessPortal !== "boolean"
    ) {
      throw unavailable();
    }

    if (
      context.entitlements.membershipType === "founder" ||
      context.entitlements.isLifetimeFounder
    ) {
      throw failure(
        409,
        "FOUNDER_BILLING_REVIEW_REQUIRED",
        "Founders do not pay regular enrollment or monthly membership fees. Review your founder membership or contact support."
      );
    }

    if (!context.entitlements.canAccessPortal) {
      throw failure(
        403,
        "BILLING_ACCOUNT_REVIEW_REQUIRED",
        "Your account requires review before secure billing can be opened."
      );
    }

    return context.member.id;
  }

  function siteOrigin() {
    let url;

    try {
      url = new URL(
        text(env.CARDLEO_SITE_URL) ||
        text(env.APP_BASE_URL) ||
        "https://www.cardleorewards.com"
      );
    } catch {
      throw unavailable();
    }

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      throw unavailable();
    }

    return url.origin;
  }

  function checkOrigin(req, origin) {
    const given =
      req.headers?.origin ??
      req.headers?.Origin;

    const site =
      req.headers?.["sec-fetch-site"] ??
      req.headers?.["Sec-Fetch-Site"];

    if (
      Array.isArray(given) ||
      Array.isArray(site) ||
      (
        given &&
        ![
          origin,
          "https://cardleorewards.com",
          "https://www.cardleorewards.com"
        ].includes(given)
      ) ||
      (
        !given &&
        site !== "same-origin"
      )
    ) {
      throw failure(
        403,
        "ORIGIN_NOT_ALLOWED",
        "Open billing from your Card Leo account."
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
          "INVALID_BILLING_REQUEST",
          "Invalid billing request."
        );
      }

      try {
        body = JSON.parse(body);
      } catch {
        throw failure(
          400,
          "INVALID_BILLING_REQUEST",
          "Invalid billing request."
        );
      }
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some(
        key => key !== "return_url"
      )
    ) {
      throw failure(
        400,
        "INVALID_BILLING_REQUEST",
        "Invalid billing request."
      );
    }

    // Compatibility field only.
    // The server fixes the return URL below.
  }

  function safeUrl(value) {
    let url;

    try {
      url = new URL(value);
    } catch {
      throw unavailable();
    }

    if (
      url.protocol !== "https:" ||
      url.hostname !== "billing.stripe.com" ||
      url.port ||
      url.username ||
      url.password
    ) {
      throw unavailable();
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

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    const fail = error =>
      res.status(error.status).json({
        success: false,
        ok: false,
        code: error.code,
        message: error.message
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

    try {
      const origin = siteOrigin();

      checkOrigin(req, origin);
      checkBody(req);

      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        throw failure(
          429,
          "RATE_LIMITED",
          "Too many billing requests. Please try again later."
        );
      }

      const context = await bounded(
        authenticate(req)
      );

      const owner = assertContext(context);

      const client = await bounded(
        getClient()
      );

      const [
        member,
        configuration,
        founderHolds
      ] = await Promise.all([
        read(
          client
            .from("signups")
            .select(
              "id,status,payment_status,membership_status,stripe_customer_id"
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
              "paid"
            ])
            .limit(1)
        )
      ]);

      if (
        member?.id !== owner ||
        !Array.isArray(founderHolds)
      ) {
        throw unavailable();
      }

      for (const field of [
        "status",
        "payment_status",
        "membership_status"
      ]) {
        if (
          text(member[field]).toLowerCase() !==
          text(context.member[field]).toLowerCase()
        ) {
          throw unavailable();
        }
      }

      if (founderHolds.length) {
        throw failure(
          409,
          "FOUNDER_BILLING_REVIEW_REQUIRED",
          "Your founder reservation or membership needs review. Do not pay regular membership fees."
        );
      }

      const key = text(env.STRIPE_SECRET_KEY);

      const mode =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      if (
        configuration?.financial_processing_enabled !== true
      ) {
        throw failure(
          503,
          "BILLING_PROCESSING_DISABLED",
          "Secure billing is not enabled yet. Contact support."
        );
      }

      if (
        !mode ||
        typeof configuration.expected_stripe_livemode !== "boolean" ||
        (
          mode[1] === "live"
        ) !== configuration.expected_stripe_livemode
      ) {
        throw failure(
          503,
          "STRIPE_MODE_MISMATCH",
          "The billing environment needs configuration. Contact support."
        );
      }

      const customerId = text(
        member.stripe_customer_id
      );

      if (
        !/^cus_[A-Za-z0-9_]+$/.test(customerId)
      ) {
        throw failure(
          409,
          "BILLING_CUSTOMER_NOT_LINKED",
          "Your account does not have a verified billing customer. Contact support if you already paid."
        );
      }

      const matches = await read(
        client
          .from("signups")
          .select("id")
          .eq("stripe_customer_id", customerId)
          .limit(2)
      );

      if (
        !Array.isArray(matches) ||
        matches.length !== 1 ||
        matches[0]?.id !== owner
      ) {
        throw unavailable();
      }

      const stripe = await bounded(
        getStripe(key)
      );

      const customer = await bounded(
        stripe.customers.retrieve(customerId)
      );

      if (
        customer?.id !== customerId ||
        customer.deleted ||
        customer.livemode !== configuration.expected_stripe_livemode ||
        [
          customer.metadata?.signup_id,
          customer.metadata?.member_id
        ]
          .filter(Boolean)
          .some(id => id !== owner)
      ) {
        throw unavailable();
      }

      // Recheck membership before creating a short-lived portal link.
      assertContext(
        await bounded(
          authenticate(req)
        ),
        owner
      );

      const session = await bounded(
        stripe.billingPortal.sessions.create({
          customer: customerId,
          return_url:
            `${origin}/portal/billing.html`
        })
      );

      if (
        session?.customer !== customerId ||
        session.livemode !== configuration.expected_stripe_livemode ||
        session.return_url !== `${origin}/portal/billing.html`
      ) {
        throw unavailable();
      }

      const url = safeUrl(session.url);

      return res.status(200).json({
        success: true,
        ok: true,
        url,
        billing_portal_url: url
      });
    } catch (error) {
      if (error?.name === "MemberAccessError") {
        if (error.status === 401) {
          return fail(
            failure(
              401,
              "AUTH_REQUIRED",
              "Please sign in to open billing."
            )
          );
        }

        if (error.status === 403) {
          return fail(
            failure(
              403,
              "BILLING_ACCOUNT_REVIEW_REQUIRED",
              "Your account requires review."
            )
          );
        }
      }

      if (error instanceof BillingPortalError) {
        return fail(error);
      }

      return fail(unavailable());
    }
  };
}

export default createBillingPortalHandler();