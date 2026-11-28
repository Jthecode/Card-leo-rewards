/**
 * Card Leo Rewards — File 42
 * Owned allowance funding through the CLR payout ledger.
 *
 * POST /api/cards/fund-allowance
 *
 * Body:
 * {
 *   "allowanceTransactionId": "UUID"
 * }
 *
 * File 11 supplies an allowance mirror linked to an
 * admin-prepared payout item.
 *
 * File 9 and SQL own:
 * - Payment-source verification.
 * - The 30-day hold.
 * - Four qualifying personal recruits.
 * - Budget checks.
 * - Atomic payout claims.
 * - Provider submission and settlement accounting.
 *
 * Historical allowances cannot independently authorize funding.
 * A provider POST or APPROVED result alone is not settlement proof.
 */

import crypto from "node:crypto";

import {
  createPayouts,
} from "../../lib/payouts.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  sanitizeAllowanceTransaction,
} from "../../lib/allowance-rewards.js";

import {
  applyRateLimit,
} from "../../lib/rate-limit.js";

export const ALLOWANCE_PAYOUT_PROTOCOL_VERSION = 1;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

const lower = (value) =>
  text(value).toLowerCase();

const upper = (value) =>
  text(value).toUpperCase();

const isObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const TYPES = Object.freeze({
  direct: "direct_referral",
  second_level: "team_referral",
  bonus: "recruitment_bonus",
  founder_pool: "founder_pool",
});

class FundingError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "FundingError";
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code, message) =>
  new FundingError(status, code, message);

const unavailable = () =>
  fail(
    503,
    "ALLOWANCE_FUNDING_UNAVAILABLE",
    "Allowance funding could not be verified. Please refresh or contact support."
  );

const review = () =>
  fail(
    409,
    "ALLOWANCE_RECONCILIATION_REQUIRED",
    "This allowance needs reconciliation. Do not create a replacement transfer; contact support."
  );

function moneyCents(value) {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" &&
          /^\d+$/.test(value)
        ? Number(value)
        : NaN;

  if (
    !Number.isSafeInteger(n) ||
    n <= 0
  ) {
    throw review();
  }

  return n;
}

function unwrapLithicObject(result) {
  if (!isObject(result?.data)) {
    throw review();
  }

  return isObject(result.data.data)
    ? result.data.data
    : result.data;
}

function unwrapLithicList(result) {
  const data = result?.data;

  if (
    Array.isArray(data?.data) &&
    data.has_more !== true
  ) {
    return data.data;
  }

  throw review();
}

function buildAllowanceIdempotencyKey(key, live) {
  if (
    !/^[A-Za-z0-9:_-]{1,240}$/.test(
      text(key)
    )
  ) {
    throw review();
  }

  const bytes = crypto
    .createHash("sha256")
    .update(
      `cardleo:lithic:payout:v1:${live ? "live" : "test"}:${key}`
    )
    .digest()
    .subarray(0, 16);

  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;

  const hex = bytes.toString("hex");

  return (
    `${hex.slice(0, 8)}-` +
    `${hex.slice(8, 12)}-` +
    `${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-` +
    hex.slice(20)
  );
}

function buildTransferMemo(itemId) {
  return `Card Leo reward payout ${itemId}`;
}

/**
 * Server-only provider adapter.
 *
 * HTTP callers cannot supply:
 * - This adapter.
 * - Transfer amounts.
 * - Source or destination accounts.
 * - Provider tokens.
 * - Verification callbacks.
 */
export function createLithicPayoutProvider({
  env,
  lithic,
  live,
  resolveDestination,
  canSubmit = () => true,
}) {
  const source = text(
    env.LITHIC_PROGRAM_ISSUING_FINANCIAL_ACCOUNT_TOKEN ||
    env.LITHIC_ISSUING_FINANCIAL_ACCOUNT_TOKEN
  );

  const category = upper(
    env.LITHIC_BOOK_TRANSFER_CATEGORY
  );

  const type = upper(
    env.LITHIC_BOOK_TRANSFER_TYPE
  );

  const subtype = text(
    env.LITHIC_BOOK_TRANSFER_SUBTYPE
  );

  const expectedBase = live
    ? "https://api.lithic.com/v1"
    : "https://sandbox.lithic.com/v1";

  if (
    lithic?.enabled !== true ||
    lithic.configured !== true ||
    typeof lithic.request !== "function" ||
    lithic.environment !==
      (live ? "production" : "sandbox") ||
    text(lithic.baseUrl).replace(/\/$/, "") !==
      expectedBase ||
    !UUID.test(source) ||
    !/^[A-Z_]{1,60}$/.test(category) ||
    !/^[A-Z_]{1,60}$/.test(type) ||
    !subtype ||
    subtype.length > 100 ||
    typeof resolveDestination !== "function"
  ) {
    throw fail(
      503,
      "LITHIC_FUNDING_NOT_CONFIGURED",
      "The approved Lithic funding accounts, environment, category, type and subtype must be configured."
    );
  }

  function assertRequest(request) {
    if (
      !UUID.test(request?.itemId || "") ||
      !UUID.test(request?.memberId || "") ||
      request.livemode !== live ||
      request.currency !== PROGRAM_RULES.currency ||
      moneyCents(request.amountCents) !==
        request.amountCents
    ) {
      throw review();
    }

    return buildAllowanceIdempotencyKey(
      request.idempotencyKey,
      live
    );
  }

  async function destination(request, sending) {
    const target = await resolveDestination(
      request.memberId,
      { sending }
    );

    if (
      !UUID.test(
        target?.financialAccountToken || ""
      ) ||
      target.financialAccountToken === source
    ) {
      throw review();
    }

    return target.financialAccountToken;
  }

  function evidence(
    request,
    status,
    extra = {}
  ) {
    return {
      memberId: request.memberId,
      amountCents: request.amountCents,
      currency: request.currency,
      idempotencyKey: request.idempotencyKey,
      livemode: live,
      status,
      ...extra,
    };
  }

  async function lookup(request) {
    const token = assertRequest(request);

    let result;

    try {
      result = await lithic.request(
        `/book_transfers/${token}`,
        {
          method: "GET",
          timeoutMs: 7000,
        }
      );
    } catch (error) {
      if (
        error?.name === "LithicApiError" &&
        error.status === 404
      ) {
        return evidence(
          request,
          "not_found",
          { definitive: true }
        );
      }

      throw unavailable();
    }

    const transfer = unwrapLithicObject(result);

    const to = await destination(
      request,
      false
    );

    const events = transfer.events;

    if (
      transfer.token !== token ||
      transfer.family !== "TRANSFER" ||
      lower(transfer.currency) !== "usd" ||
      transfer.category !== category ||
      transfer.external_id !==
        `clr-payout:${request.itemId}` ||
      !Number.isSafeInteger(
        transfer.settled_amount
      ) ||
      !Number.isSafeInteger(
        transfer.pending_amount
      ) ||
      transfer.settled_amount < 0 ||
      transfer.pending_amount < 0 ||
      !Array.isArray(events) ||
      !events.length
    ) {
      throw review();
    }

    for (const event of events) {
      if (
        event.from_financial_account_token !== source ||
        event.to_financial_account_token !== to ||
        event.type !== type ||
        event.subtype !== subtype ||
        event.memo !== buildTransferMemo(request.itemId) ||
        !["APPROVED", "DECLINED"].includes(
          event.result
        ) ||
        !Number.isSafeInteger(event.amount) ||
        event.amount < 0
      ) {
        throw review();
      }
    }

    const status = upper(transfer.status);
    const resultStatus = upper(transfer.result);

    const approvedAmount = events
      .filter(
        (event) => event.result === "APPROVED"
      )
      .reduce(
        (sum, event) => sum + event.amount,
        0
      );

    if (
      status === "SETTLED" &&
      resultStatus === "APPROVED" &&
      transfer.settled_amount ===
        request.amountCents &&
      transfer.pending_amount === 0 &&
      approvedAmount === request.amountCents
    ) {
      const approved = events.filter(
        (event) => event.result === "APPROVED"
      );

      const times = approved.map(
        (event) => Date.parse(event.created)
      );

      if (
        times.some(
          (time) =>
            !Number.isFinite(time) ||
            time <= 0
        )
      ) {
        throw review();
      }

      return evidence(
        request,
        "settled",
        {
          providerReference: token,

          settledAt: new Date(
            Math.max(...times)
          ).toISOString(),
        }
      );
    }

    if (
      status === "PENDING" &&
      resultStatus === "APPROVED" &&
      transfer.settled_amount +
        transfer.pending_amount ===
        request.amountCents
    ) {
      return evidence(
        request,
        "pending",
        { providerReference: token }
      );
    }

    if (
      status === "DECLINED" &&
      resultStatus === "DECLINED" &&
      transfer.settled_amount === 0 &&
      transfer.pending_amount === 0 &&
      events.every(
        (event) => event.result === "DECLINED"
      ) &&
      events.some(
        (event) =>
          event.amount === request.amountCents
      )
    ) {
      return evidence(
        request,
        "failed",
        {
          providerReference: token,
          definitive: true,
        }
      );
    }

    // Reversals, returns and ambiguous amounts require reconciliation.
    return evidence(request, "unknown");
  }

  async function submit(request) {
    const token = assertRequest(request);

    if (!canSubmit()) {
      throw unavailable();
    }

    const to = await destination(
      request,
      true
    );

    if (!canSubmit()) {
      throw unavailable();
    }

    return lithic.request(
      "/book_transfers",
      {
        method: "POST",
        timeoutMs: 7000,

        headers: {
          "Idempotency-Key": token,
        },

        body: {
          token,
          amount: request.amountCents,

          from_financial_account_token:
            source,

          to_financial_account_token:
            to,

          category,
          type,
          subtype,

          memo: buildTransferMemo(
            request.itemId
          ),

          external_id:
            `clr-payout:${request.itemId}`,

          on_closed_account: "FAIL",
        },
      }
    );
  }

  return Object.freeze({
    name: "lithic",
    livemode: live,
    lookup,
    submit,
  });
}

export function createFundAllowanceHandler({
  env = process.env,

  authenticate = async (req) =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getAuthenticatedMember(req),

  getEntitlements = async (id) =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(id),

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getLithic = async () => {
    const module = await import(
      "../../lib/lithic.js"
    );

    return {
      request: module.lithicRequest,
      enabled: module.isLithicEnabled(),
      configured: module.isLithicConfigured(),
      environment: module.getLithicEnvironment(),

      baseUrl:
        module.getLithicConfigForDebug().baseUrl,
    };
  },

  createPayoutService = (options) =>
    createPayouts(options),

  verifyInvoice = undefined,
  getStripe = undefined,

  rateLimit = (req, res) =>
    applyRateLimit(
      req,
      res,
      {
        prefix: "fund-allowance",
        limit: 10,
        windowMs: 15 * 60 * 1000,
        includeMethod: true,
      }
    ),

  now = () => Date.now(),
  timeoutMs = 10000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid funding timeout."
    );
  }

  function assertContext(
    context,
    owner = null,
    sending = true
  ) {
    const e = context?.entitlements;

    if (
      !UUID.test(context?.member?.id || "") ||
      (
        owner &&
        context.member.id !== owner
      ) ||
      !e ||
      !["regular", "founder"].includes(
        e.membershipType
      ) ||
      [
        "membershipActive",
        "canAccessPortal",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
        "payoutMembershipEligible",
      ].some(
        (key) => typeof e[key] !== "boolean"
      )
    ) {
      throw unavailable();
    }

    if (
      !e.canAccessPortal ||
      (
        sending &&
        (
          !e.membershipActive ||
          !e.payoutMembershipEligible
        )
      ) ||
      (
        e.membershipType === "founder" &&
        (
          !e.isLifetimeFounder ||
          e.requiresMonthlyPayment
        )
      ) ||
      (
        e.membershipType === "regular" &&
        (
          e.isLifetimeFounder ||
          !e.requiresMonthlyPayment
        )
      )
    ) {
      throw fail(
        403,
        "ALLOWANCE_MEMBER_NOT_ELIGIBLE",
        "Your membership is not currently eligible for allowance funding."
      );
    }

    return context.member.id;
  }

  function checkOrigin(req) {
    let url;

    try {
      url = new URL(
        text(
          env.CARDLEO_SITE_URL ||
          env.APP_BASE_URL
        ) ||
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

    const origin =
      req.headers?.origin ??
      req.headers?.Origin;

    const site =
      req.headers?.["sec-fetch-site"] ??
      req.headers?.["Sec-Fetch-Site"];

    if (
      Array.isArray(origin) ||
      Array.isArray(site) ||
      (
        origin &&
        ![
          url.origin,
          "https://cardleorewards.com",
          "https://www.cardleorewards.com",
        ].includes(origin)
      ) ||
      (
        !origin &&
        site !== "same-origin"
      )
    ) {
      throw fail(
        403,
        "ORIGIN_NOT_ALLOWED",
        "Open funding from your Card Leo account."
      );
    }
  }

  function getRequestBody(req) {
    let body = req.body;

    if (Buffer.isBuffer(body)) {
      body = body.toString("utf8");
    }

    if (typeof body === "string") {
      if (Buffer.byteLength(body) > 2048) {
        throw fail(
          400,
          "INVALID_ALLOWANCE_REQUEST",
          "Invalid allowance request."
        );
      }

      try {
        body = JSON.parse(body);
      } catch {
        throw fail(
          400,
          "INVALID_ALLOWANCE_REQUEST",
          "Invalid allowance request."
        );
      }
    }

    const aliases = [
      "allowanceTransactionId",
      "allowance_transaction_id",
      "transactionId",
      "transaction_id",
    ];

    if (
      !isObject(body) ||
      Object.keys(body).length !== 1 ||
      !aliases.includes(
        Object.keys(body)[0]
      )
    ) {
      throw fail(
        400,
        "INVALID_ALLOWANCE_REQUEST",
        "Send only allowanceTransactionId. Amounts and accounts are selected by the server."
      );
    }

    const id = text(
      body[Object.keys(body)[0]]
    );

    if (!UUID.test(id)) {
      throw fail(
        400,
        "INVALID_ALLOWANCE_IDENTIFIER",
        "A valid allowanceTransactionId is required."
      );
    }

    return id.toLowerCase();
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

    const sendError = (error) =>
      res.status(error.status).json({
        success: false,
        ok: false,
        code: error.code,
        message: error.message,
      });

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

      return sendError(
        fail(
          405,
          "METHOD_NOT_ALLOWED",
          "Use POST."
        )
      );
    }

    let requestOpen = true;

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

    try {
      checkOrigin(req);

      const allowanceId =
        getRequestBody(req);

      const rate = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) return;

      if (rate?.allowed !== true) {
        throw fail(
          429,
          "RATE_LIMITED",
          "Too many funding requests. Please try again later."
        );
      }

      const context = await bounded(
        authenticate(req)
      );

      const owner = assertContext(
        context,
        null,
        false
      );

      const client = await bounded(
        getClient()
      );

      const allowance = await read(
        client
          .from("allowance_transactions")
          .select("*")
          .eq("id", allowanceId)
          .eq("member_id", owner)
          .maybeSingle()
      );

      if (!allowance) {
        throw fail(
          404,
          "ALLOWANCE_NOT_FOUND",
          "Allowance transaction not found."
        );
      }

      const metadata = allowance.metadata;

      if (
        !isObject(metadata) ||
        metadata.clr_protocol_version !== 1 ||
        metadata.allowance_is_ledger_mirror !== true ||
        !UUID.test(
          metadata.clr_award_id || ""
        ) ||
        !UUID.test(
          metadata.clr_payout_item_id || ""
        )
      ) {
        throw review();
      }

      async function loadLinkedRecords() {
        const [
          award,
          item,
        ] = await Promise.all([
          read(
            client
              .from("clr_reward_awards")
              .select("*")
              .eq(
                "id",
                metadata.clr_award_id
              )
              .eq(
                "recipient_signup_id",
                owner
              )
              .maybeSingle()
          ),

          read(
            client
              .from("clr_payout_items")
              .select("*")
              .eq(
                "id",
                metadata.clr_payout_item_id
              )
              .eq(
                "recipient_signup_id",
                owner
              )
              .maybeSingle()
          ),
        ]);

        if (
          !award ||
          !item ||
          allowance.member_id !== owner ||
          item.award_id !== award.id ||
          item.recipient_signup_id !== owner ||
          award.recipient_signup_id !== owner ||
          item.id !== metadata.clr_payout_item_id ||
          award.id !== metadata.clr_award_id ||
          allowance.direction !== "credit" ||
          lower(allowance.currency) !== "usd" ||
          award.currency !== "usd" ||
          allowance.transaction_type !==
            TYPES[award.award_kind] ||
          moneyCents(allowance.amount_cents) !==
            moneyCents(award.amount_cents) ||
          moneyCents(item.amount_cents) !==
            moneyCents(award.amount_cents) ||
          ![
            "reserved",
            "processing",
            "paid",
          ].includes(award.status) ||
          ![
            "queued",
            "processing",
            "unknown",
            "settled",
          ].includes(item.status) ||
          (
            item.status === "settled"
          ) !== (
            award.status === "paid"
          )
        ) {
          throw review();
        }

        if (
          item.status === "queued" &&
          allowance.status !== "ready_to_fund"
        ) {
          throw review();
        }

        if (
          [
            "direct",
            "second_level",
            "bonus",
          ].includes(award.award_kind)
        ) {
          const expected = {
            direct:
              PROGRAM_RULES.monthlyAllocation
                .directReferralCents,

            second_level:
              PROGRAM_RULES.monthlyAllocation
                .secondLevelReferralCents,

            bonus:
              PROGRAM_RULES.referral
                .bonusCentsPerMilestone,
          };

          if (
            moneyCents(award.amount_cents) !==
            expected[award.award_kind]
          ) {
            throw review();
          }
        } else if (
          award.award_kind !== "founder_pool" ||
          !UUID.test(
            award.pool_period_id || ""
          ) ||
          !text(award.pool_state_code)
        ) {
          throw review();
        }

        return { award, item };
      }

      const initial =
        await loadLinkedRecords();

      const sending =
        initial.item.status === "queued";

      assertContext(
        context,
        owner,
        sending
      );

      const configuration = await read(
        client
          .from("clr_program_configuration")
          .select("*")
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        typeof configuration?.expected_stripe_livemode !==
          "boolean"
      ) {
        throw unavailable();
      }

      if (
        initial.item.status === "queued" &&
        (
          configuration.financial_processing_enabled !==
            true ||
          configuration.payouts_enabled !== true
        )
      ) {
        throw fail(
          503,
          "PAYOUTS_DISABLED",
          "Financial processing and payouts must both be enabled before funding."
        );
      }

      const live =
        configuration.expected_stripe_livemode;

      const lithic = await bounded(
        getLithic()
      );

      const rawRequest =
        lithic.request;

      const transport = {
        ...lithic,

        request: (path, options) =>
          bounded(
            rawRequest(path, options)
          ),
      };

      async function resolveDestination(
        memberId,
        { sending }
      ) {
        if (memberId !== owner) {
          throw review();
        }

        const card = await read(
          client
            .from("member_cards")
            .select("*")
            .eq("member_id", owner)
            .maybeSingle()
        );

        if (
          !card ||
          card.member_id !== owner ||
          (
            allowance.member_card_id &&
            allowance.member_card_id !== card.id
          ) ||
          !UUID.test(
            card.lithic_account_holder_token || ""
          ) ||
          !UUID.test(
            card.lithic_account_token || ""
          ) ||
          !UUID.test(
            card.lithic_card_token || ""
          )
        ) {
          throw review();
        }

        const accounts = unwrapLithicList(
          await transport.request(
            "/financial_accounts?account_token=" +
            encodeURIComponent(
              card.lithic_account_token
            ) +
            "&type=ISSUING",
            {
              method: "GET",
              timeoutMs: 7000,
            }
          )
        );

        const matches = accounts.filter(
          (account) =>
            account.account_token ===
              card.lithic_account_token &&
            account.type === "ISSUING"
        );

        if (
          matches.length !== 1 ||
          !UUID.test(
            matches[0].token || ""
          )
        ) {
          throw review();
        }

        if (sending) {
          assertContext(
            await bounded(
              authenticate(req)
            ),
            owner
          );

          const [
            holderResult,
            cardResult,
            sourceResult,
          ] = await Promise.all([
            transport.request(
              `/account_holders/${card.lithic_account_holder_token}`,
              {
                method: "GET",
                timeoutMs: 7000,
              }
            ),

            transport.request(
              `/cards/${card.lithic_card_token}`,
              {
                method: "GET",
                timeoutMs: 7000,
              }
            ),

            transport.request(
              "/financial_accounts?type=ISSUING",
              {
                method: "GET",
                timeoutMs: 7000,
              }
            ),
          ]);

          const holder =
            unwrapLithicObject(holderResult);

          const providerCard =
            unwrapLithicObject(cardResult);

          const source = text(
            env.LITHIC_PROGRAM_ISSUING_FINANCIAL_ACCOUNT_TOKEN ||
            env.LITHIC_ISSUING_FINANCIAL_ACCOUNT_TOKEN
          );

          const sources = unwrapLithicList(
            sourceResult
          ).filter(
            (account) => account.token === source
          );

          if (
            upper(
              card.lithic_account_holder_status
            ) !== "ACCEPTED" ||
            holder.token !==
              card.lithic_account_holder_token ||
            holder.account_token !==
              card.lithic_account_token ||
            holder.status !== "ACCEPTED" ||
            providerCard.token !==
              card.lithic_card_token ||
            providerCard.account_token !==
              card.lithic_account_token ||
            providerCard.state !== "OPEN" ||
            providerCard.type !== "VIRTUAL" ||
            matches[0].status !== "OPEN" ||
            sources.length !== 1 ||
            sources[0].type !== "ISSUING" ||
            sources[0].status !== "OPEN" ||
            sources[0].account_token != null
          ) {
            throw review();
          }

          const [
            fresh,
            latestConfig,
          ] = await Promise.all([
            read(
              client
                .from("member_cards")
                .select("*")
                .eq("member_id", owner)
                .maybeSingle()
            ),

            read(
              client
                .from("clr_program_configuration")
                .select(
                  "financial_processing_enabled,payouts_enabled,expected_stripe_livemode"
                )
                .eq("id", 1)
                .maybeSingle()
            ),
          ]);

          if (
            latestConfig?.financial_processing_enabled !==
              true ||
            latestConfig.payouts_enabled !== true ||
            latestConfig.expected_stripe_livemode !==
              live ||
            fresh?.card_paused === true ||
            [
              "closed",
              "terminated",
              "canceled",
              "cancelled",
              "paused",
              "suspended",
              "blocked",
            ].includes(
              lower(fresh?.card_status)
            )
          ) {
            throw review();
          }

          for (const key of [
            "id",
            "member_id",
            "lithic_account_holder_token",
            "lithic_account_holder_status",
            "lithic_account_token",
            "lithic_card_token",
          ]) {
            if (
              !fresh ||
              fresh[key] !== card[key]
            ) {
              throw review();
            }
          }
        }

        return {
          financialAccountToken:
            matches[0].token,
        };
      }

      const provider =
        createLithicPayoutProvider({
          env,
          lithic: transport,
          live,
          resolveDestination,

          canSubmit: () =>
            requestOpen &&
            !res.writableEnded,
        });

      if (sending) {
        await resolveDestination(
          owner,
          { sending: true }
        );
      }

      // The member can request only their existing,
      // admin-prepared payout item.
      //
      // SQL still decides holds, recruitment qualification,
      // budget availability and transfer claims.
      const service = createPayoutService({
        env,

        getClient: async () => client,

        getEntitlements,

        ...(verifyInvoice
          ? { verifyInvoice }
          : {}),

        ...(getStripe
          ? { getStripe }
          : {}),

        getProvider: async () => provider,

        now,

        timeoutMs: Math.min(
          timeoutMs,
          8000
        ),
      });

      assertContext(
        await bounded(
          authenticate(req)
        ),
        owner,
        sending
      );

      await bounded(
        service.processPayoutItem({
          itemId: initial.item.id,
        })
      );

      const final =
        await loadLinkedRecords();

      const item = final.item;

      if (item.status === "settled") {
        const attempt = await read(
          client
            .from("clr_payout_attempts")
            .select("*")
            .eq("item_id", item.id)
            .eq(
              "attempt_number",
              item.attempt_count
            )
            .maybeSingle()
        );

        if (
          !attempt ||
          !text(attempt.idempotency_key) ||
          item.provider !== "lithic"
        ) {
          throw review();
        }

        const evidence = await bounded(
          provider.lookup({
            itemId: item.id,
            memberId: owner,

            amountCents: moneyCents(
              item.amount_cents
            ),

            currency: "usd",

            idempotencyKey:
              attempt.idempotency_key,

            livemode: live,
          })
        );

        if (
          evidence.status !== "settled" ||
          evidence.providerReference !==
            item.provider_reference
        ) {
          throw review();
        }
      }

      const nextStatus =
        item.status === "settled"
          ? "funded"
          : "processing";

      const providerStatus =
        item.status === "settled"
          ? "SETTLED"
          : item.status === "unknown"
            ? "RECONCILIATION_REQUIRED"
            : "PROCESSING";

      const update = await bounded(
        client
          .from("allowance_transactions")
          .update({
            status: nextStatus,
            provider: "lithic",
            provider_status: providerStatus,

            funded_at:
              item.status === "settled"
                ? item.settled_at
                : null,

            updated_at:
              new Date(now()).toISOString(),
          })
          .eq("id", allowanceId)
          .eq("member_id", owner)
          .eq("status", allowance.status)
          .eq(
            "amount_cents",
            allowance.amount_cents
          )
          .eq("direction", "credit")
          .eq(
            "currency",
            allowance.currency
          )
          .eq(
            "transaction_type",
            allowance.transaction_type
          )
          .contains("metadata", {
            clr_award_id:
              metadata.clr_award_id,

            clr_payout_item_id:
              metadata.clr_payout_item_id,

            clr_protocol_version: 1,
            allowance_is_ledger_mirror: true,
          })
          .select("*")
          .maybeSingle()
          .abortSignal(
            AbortSignal.timeout(timeoutMs)
          )
      );

      if (
        update?.error ||
        !update?.data
      ) {
        throw fail(
          503,
          "ALLOWANCE_MIRROR_UPDATE_REQUIRED",
          "The payout may already be submitted or settled. Its allowance display needs reconciliation. Do not create another transfer; contact support."
        );
      }

      const funded =
        item.status === "settled";

      return res
        .status(funded ? 200 : 202)
        .json({
          success: true,
          ok: true,
          authenticated: true,

          protocolVersion: 1,
          ledgerSource: "clr",

          funded,

          alreadyFunded:
            funded &&
            initial.item.status === "settled",

          processing: !funded,

          requiresReconciliation:
            item.status === "unknown",

          payoutStatus: item.status,

          member: {
            id: owner,

            membershipType:
              context.entitlements.membershipType,

            isLifetimeFounder:
              context.entitlements.isLifetimeFounder,
          },

          allowance:
            sanitizeAllowanceTransaction(
              update.data
            ),

          transfer: {
            amountCents: moneyCents(
              item.amount_cents
            ),

            amount:
              moneyCents(item.amount_cents) / 100,

            currency: "USD",
          },

          provider: {
            name: "lithic",
            environment: lithic.environment,
            status: providerStatus,
          },

          // A ledger payout total is not the live card balance.
          balance: null,
          balanceSource: "not_checked",

          links: {
            card: "/portal/card.html",
            memberCard: "/api/cards/member-card",
          },

          message: funded
            ? "Your reward payout is recorded as settled. Check your card page for its current balance."
            : "Your payout is processing or needs reconciliation. It has not been confirmed funded. Do not create a replacement transfer.",
        });
    } catch (error) {
      if (
        error?.name === "MemberAccessError"
      ) {
        if (error.status === 401) {
          return sendError(
            fail(
              401,
              "AUTH_REQUIRED",
              "Please sign in to continue."
            )
          );
        }

        if (error.status === 403) {
          return sendError(
            fail(
              403,
              "ALLOWANCE_MEMBER_NOT_ELIGIBLE",
              "Your membership needs review before funding."
            )
          );
        }
      }

      if (error instanceof FundingError) {
        return sendError(error);
      }

      if (
        error?.name === "PayoutError" &&
        [
          400,
          403,
          404,
          409,
          503,
        ].includes(error.status)
      ) {
        return sendError(
          fail(
            error.status,
            "ALLOWANCE_PAYOUT_REVIEW_REQUIRED",
            "The payout requirements or transfer outcome need verification. No replacement transfer should be created. Contact support."
          )
        );
      }

      return sendError(
        unavailable()
      );
    } finally {
      requestOpen = false;
    }
  };
}

export default createFundAllowanceHandler();