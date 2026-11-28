/**
 * Card Leo Rewards — File 9: server-only payout orchestration.
 *
 * Call only after admin/cron authorization.
 *
 * Never accept amounts, beneficiaries, provider adapters or verification
 * callbacks from an HTTP request body.
 *
 * SQL owns holds, four-recruit checks, budgets, claims and unique attempts.
 *
 * An approved provider adapter must be wired server-side before money can move.
 */

import { PROGRAM_RULES } from "./program-rules.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

import {
  recordPaidInvoice,
} from "./payment-ledger.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAGE_SIZE = 500;
const MAX_ROWS = 100000;

const text = value =>
  typeof value === "string" ? value.trim() : "";

const objectId = value =>
  typeof value === "object" && value ? value.id : value;

export class PayoutError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "PayoutError";
    this.status = status;
    this.code = code;
  }
}

function error(status, code, message) {
  return new PayoutError(status, code, message);
}

function unavailable() {
  return error(
    503,
    "PAYOUT_SERVICE_UNAVAILABLE",
    "Payout information is temporarily unavailable."
  );
}

function review() {
  return error(
    409,
    "PAYOUT_REQUIRES_REVIEW",
    "This payout requires reconciliation before money can be sent."
  );
}

function id(value) {
  if (!UUID.test(text(value))) {
    throw error(
      400,
      "INVALID_PAYOUT_IDENTIFIER",
      "A valid payout identifier is required."
    );
  }

  return value.trim().toLowerCase();
}

function amount(value) {
  const result = Number(value);

  if (!Number.isSafeInteger(result) || result <= 0) {
    throw review();
  }

  return result;
}

function safeItem(item) {
  return {
    id: item.id,
    batchId: item.batch_id,
    awardId: item.award_id,
    memberId: item.recipient_signup_id,
    amountCents: amount(item.amount_cents),
    currency: PROGRAM_RULES.currency,
    status: item.status,
    attemptCount: item.attempt_count,
    holdReleaseAt: item.hold_release_at,
    settledAt: item.settled_at || null,
  };
}

export function createPayouts({
  env = process.env,

  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  getEntitlements = getMemberEntitlements,

  verifyInvoice = recordPaidInvoice,

  getStripe = async key => {
    const { default: Stripe } = await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",
      timeout: 8000,
      maxNetworkRetries: 0,
    });
  },

  getProvider = null,

  now = () => Date.now(),

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError("Invalid payout timeout.");
  }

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

  async function read(query) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      throw unavailable();
    }

    return result.data;
  }

  async function rpc(client, name, args) {
    const result = await bounded(
      client
        .rpc(name, args)
        .abortSignal(
          AbortSignal.timeout(timeoutMs)
        )
    );

    if (result.error) {
      if (
        result.error.message ===
        "CLR_PROCESSING_DISABLED"
      ) {
        throw error(
          503,
          "PAYOUTS_DISABLED",
          "Financial processing and payouts must both be enabled."
        );
      }

      if (result.error.code === "P0001") {
        throw review();
      }

      throw unavailable();
    }

    if (result.data == null) {
      throw unavailable();
    }

    return result.data;
  }

  async function rows(build) {
    const result = [];

    for (
      let offset = 0;
      offset <= MAX_ROWS;
      offset += PAGE_SIZE
    ) {
      const page = await read(
        build().range(
          offset,
          offset + PAGE_SIZE - 1
        )
      );

      if (!Array.isArray(page)) {
        throw unavailable();
      }

      result.push(...page);

      if (result.length > MAX_ROWS) {
        throw unavailable();
      }

      if (page.length < PAGE_SIZE) {
        return result;
      }
    }

    throw unavailable();
  }

  async function config(client, sending = false) {
    const configuration = await read(
      client
        .from("clr_program_configuration")
        .select("*")
        .eq("id", 1)
        .maybeSingle()
    );

    if (
      !configuration ||
      typeof configuration.expected_stripe_livemode !==
        "boolean"
    ) {
      throw error(
        503,
        "PAYOUT_ENVIRONMENT_NOT_CONFIGURED",
        "The payout environment must be configured."
      );
    }

    if (
      sending &&
      (
        configuration.financial_processing_enabled !== true ||
        configuration.payouts_enabled !== true
      )
    ) {
      throw error(
        503,
        "PAYOUTS_DISABLED",
        "Financial processing and payouts must both be enabled."
      );
    }

    return configuration;
  }

  /**
   * Recheck all still-valid funding sources, including sources backing
   * bonuses and pool liabilities.
   *
   * An API error, partial dispute or unverifiable source stops the run.
   * This deliberately favors correctness over batch throughput.
   */
  async function verifySources(client, configuration) {
    const key = text(env.STRIPE_SECRET_KEY);

    const match =
      /^(?:sk|rk)_(test|live)_.+$/.exec(key);

    if (
      !match ||
      (match[1] === "live") !==
        configuration.expected_stripe_livemode
    ) {
      throw error(
        503,
        "PAYOUT_ENVIRONMENT_MISMATCH",
        "Stripe and payout environments must match."
      );
    }

    const payments = await rows(() =>
      client
        .from("clr_payments")
        .select("*")
        .eq("status", "paid")
        .in("payment_kind", [
          "monthly",
          "arrears",
          "founder",
        ])
        .order("id", {
          ascending: true,
        })
    );

    let stripe;

    for (const payment of payments) {
      if (
        payment.livemode !==
          configuration.expected_stripe_livemode ||
        payment.currency !== PROGRAM_RULES.currency ||
        Number(payment.refunded_cents) !== 0
      ) {
        throw review();
      }

      if (payment.payment_kind !== "founder") {
        if (!payment.stripe_invoice_id) {
          throw review();
        }

        const result = await bounded(
          verifyInvoice({
            memberId: payment.signup_id,
            invoiceId: payment.stripe_invoice_id,
          })
        );

        if (
          result?.usable !== true ||
          result.requiresReview === true ||
          result.payment?.id !== payment.id
        ) {
          throw review();
        }

        continue;
      }

      if (!stripe) {
        stripe = await bounded(
          getStripe(key)
        );
      }

      if (
        !/^pi_[A-Za-z0-9_]+$/.test(
          payment.stripe_payment_intent_id || ""
        )
      ) {
        throw review();
      }

      const intent = await bounded(
        stripe.paymentIntents.retrieve(
          payment.stripe_payment_intent_id,
          {
            expand: ["latest_charge"],
          }
        )
      );

      const charge =
        typeof intent.latest_charge === "string"
          ? await bounded(
              stripe.charges.retrieve(
                intent.latest_charge
              )
            )
          : intent.latest_charge;

      if (
        intent.id !== payment.stripe_payment_intent_id ||
        intent.object !== "payment_intent" ||
        intent.livemode !==
          configuration.expected_stripe_livemode ||
        intent.currency !== payment.currency ||
        intent.status !== "succeeded" ||
        intent.amount !== PROGRAM_RULES.founder.purchaseCents ||
        intent.amount_received !==
          Number(payment.collected_cents) ||
        Number(payment.collected_cents) !==
          PROGRAM_RULES.founder.purchaseCents ||
        intent.metadata?.signup_id !== payment.signup_id ||
        intent.metadata?.cardleo_membership_type !== "founder" ||
        !charge ||
        charge.object !== "charge" ||
        charge.livemode !==
          configuration.expected_stripe_livemode ||
        charge.currency !== payment.currency ||
        objectId(charge.payment_intent) !== intent.id ||
        !objectId(intent.customer) ||
        objectId(charge.customer) !==
          objectId(intent.customer) ||
        charge.paid !== true ||
        charge.captured !== true ||
        charge.amount !== Number(payment.collected_cents) ||
        charge.amount_captured !==
          Number(payment.collected_cents) ||
        !Number.isSafeInteger(charge.amount_refunded) ||
        charge.amount_refunded < 0 ||
        charge.amount_refunded >
          Number(payment.collected_cents)
      ) {
        throw review();
      }

      if (charge.amount_refunded > 0) {
        await rpc(
          client,
          "clr_record_payment_reversal",
          {
            p_payment_id: payment.id,

            p_idempotency_key:
              `stripe:refund-total:${charge.id}:${charge.amount_refunded}`,

            p_kind: "refund",

            p_total_refunded_cents:
              charge.amount_refunded,
          }
        );

        throw review();
      }

      if (charge.disputed !== false) {
        throw review();
      }
    }
  }

  async function item(client, itemId) {
    const result = await read(
      client
        .from("clr_payout_items")
        .select("*")
        .eq("id", itemId)
        .maybeSingle()
    );

    if (!result) {
      throw error(
        404,
        "PAYOUT_ITEM_NOT_FOUND",
        "Payout item not found."
      );
    }

    return result;
  }

  async function eligible(client, payoutItem) {
    const member = await bounded(
      getEntitlements(
        payoutItem.recipient_signup_id
      )
    );

    if (
      member?.member?.id !==
        payoutItem.recipient_signup_id ||
      member.entitlements?.payoutMembershipEligible !== true
    ) {
      throw error(
        403,
        "PAYOUT_MEMBERSHIP_NOT_ELIGIBLE",
        "This membership is not eligible for a payout."
      );
    }

    const award = await read(
      client
        .from("clr_reward_awards")
        .select("*")
        .eq("id", payoutItem.award_id)
        .maybeSingle()
    );

    const release = Date.parse(
      award?.hold_release_at
    );

    const started = Date.parse(
      award?.hold_started_at
    );

    const current = now();

    if (
      !award ||
      award.recipient_signup_id !==
        payoutItem.recipient_signup_id ||
      amount(award.amount_cents) !==
        amount(payoutItem.amount_cents) ||
      award.currency !== PROGRAM_RULES.currency ||
      !["reserved", "processing"].includes(award.status) ||
      !Number.isFinite(current) ||
      !Number.isFinite(started) ||
      !Number.isFinite(release) ||
      release > current ||
      release - started <
        PROGRAM_RULES.payout.minimumHoldDays * 86400000
    ) {
      throw review();
    }

    // The claim RPC recomputes the four-recruit gate
    // and source/budget checks.
  }

  async function provider(configuration) {
    if (typeof getProvider !== "function") {
      throw error(
        503,
        "PAYOUT_PROVIDER_NOT_CONFIGURED",
        "An approved payout provider must be connected before money can be sent."
      );
    }

    const payoutProvider = await bounded(
      getProvider()
    );

    if (
      !payoutProvider ||
      !/^[a-z0-9_-]{1,40}$/.test(
        payoutProvider.name || ""
      ) ||
      payoutProvider.livemode !==
        configuration.expected_stripe_livemode ||
      typeof payoutProvider.lookup !== "function" ||
      typeof payoutProvider.submit !== "function"
    ) {
      throw error(
        503,
        "PAYOUT_PROVIDER_NOT_CONFIGURED",
        "The payout provider configuration is incomplete or uses the wrong environment."
      );
    }

    return payoutProvider;
  }

  function requestFor(
    payoutItem,
    key,
    configuration
  ) {
    return Object.freeze({
      itemId: payoutItem.id,

      memberId:
        payoutItem.recipient_signup_id,

      amountCents:
        amount(payoutItem.amount_cents),

      currency: PROGRAM_RULES.currency,

      idempotencyKey: key,

      livemode:
        configuration.expected_stripe_livemode,
    });
  }

  function validateEvidence(evidence, request) {
    if (
      !evidence ||
      ![
        "not_found",
        "pending",
        "settled",
        "failed",
        "unknown",
      ].includes(evidence.status) ||
      evidence.memberId !== request.memberId ||
      evidence.amountCents !== request.amountCents ||
      evidence.currency !== request.currency ||
      evidence.idempotencyKey !== request.idempotencyKey ||
      evidence.livemode !== request.livemode
    ) {
      throw review();
    }

    if (
      ["pending", "settled", "failed"].includes(
        evidence.status
      ) &&
      (
        !text(evidence.providerReference) ||
        evidence.providerReference.length > 200
      )
    ) {
      throw review();
    }

    return evidence;
  }

  async function unknown(client, itemId) {
    await rpc(
      client,
      "clr_note_payout_failure",
      {
        p_item_id: itemId,

        p_error_code:
          "PROVIDER_RESULT_UNKNOWN",

        p_verified_not_transferred: false,
      }
    );
  }

  async function saveEvidence(
    client,
    payoutProvider,
    request,
    evidence
  ) {
    const verified = validateEvidence(
      evidence,
      request
    );

    if (
      ["not_found", "unknown"].includes(
        verified.status
      )
    ) {
      await unknown(
        client,
        request.itemId
      );
    } else {
      await rpc(
        client,
        "clr_note_payout_submission",
        {
          p_item_id: request.itemId,

          p_provider:
            payoutProvider.name,

          p_provider_reference:
            verified.providerReference,
        }
      );

      if (verified.status === "settled") {
        const settled = Date.parse(
          verified.settledAt
        );

        const current = now();

        if (
          !Number.isFinite(current) ||
          !Number.isFinite(settled) ||
          settled <= 0 ||
          settled > current + 300000
        ) {
          throw review();
        }

        await rpc(
          client,
          "clr_complete_payout_item",
          {
            p_item_id: request.itemId,

            p_provider:
              payoutProvider.name,

            p_provider_reference:
              verified.providerReference,

            p_settled_at:
              new Date(settled).toISOString(),
          }
        );
      } else if (verified.status === "failed") {
        await rpc(
          client,
          "clr_note_payout_failure",
          {
            p_item_id: request.itemId,

            p_error_code:
              "PROVIDER_TRANSFER_FAILED",

            p_verified_not_transferred:
              verified.definitive === true,
          }
        );
      }
    }

    return safeItem(
      await item(
        client,
        request.itemId
      )
    );
  }

  function safe(operation) {
    return async (...args) => {
      try {
        return await operation(...args);
      } catch (failure) {
        if (failure instanceof PayoutError) {
          throw failure;
        }

        throw unavailable();
      }
    };
  }

  const preparePayoutBatch = safe(
    async ({
      idempotencyKey,
      batchKind = "rewards",
      poolPeriodId = null,
    }) => {
      if (
        !/^[A-Za-z0-9:_-]{1,160}$/.test(
          text(idempotencyKey)
        ) ||
        !["rewards", "pool"].includes(batchKind) ||
        (
          batchKind === "rewards" &&
          poolPeriodId !== null
        ) ||
        (
          batchKind === "pool" &&
          !poolPeriodId
        )
      ) {
        throw error(
          400,
          "INVALID_PAYOUT_BATCH",
          "Provide a stable payout key and valid batch type."
        );
      }

      const period =
        poolPeriodId === null
          ? null
          : id(poolPeriodId);

      const client = await bounded(
        getClient()
      );

      const configuration = await config(
        client,
        true
      );

      await verifySources(
        client,
        configuration
      );

      const batch = await rpc(
        client,
        "clr_prepare_payout",
        {
          p_idempotency_key:
            `cardleo:${text(idempotencyKey)}`,

          p_batch_kind: batchKind,

          p_pool_period_id: period,
        }
      );

      return {
        id: batch.id,

        batchKind: batch.batch_kind,

        poolPeriodId:
          batch.pool_period_id,

        status: batch.status,

        plannedCents:
          Number(batch.planned_cents),

        completedAt:
          batch.completed_at || null,
      };
    }
  );

  const processPayoutItem = safe(
    async ({ itemId }) => {
      const key = id(itemId);

      const client = await bounded(
        getClient()
      );

      let payoutItem = await item(
        client,
        key
      );

      if (payoutItem.status === "settled") {
        return safeItem(payoutItem);
      }

      const reconciling =
        ["processing", "unknown"].includes(
          payoutItem.status
        );

      const configuration = await config(
        client,
        !reconciling
      );

      const payoutProvider = await provider(
        configuration
      );

      let claim;

      if (reconciling) {
        const attempt = await read(
          client
            .from("clr_payout_attempts")
            .select("*")
            .eq("item_id", key)
            .eq(
              "attempt_number",
              payoutItem.attempt_count
            )
            .maybeSingle()
        );

        if (
          !attempt ||
          !text(attempt.idempotency_key) ||
          (
            attempt.provider &&
            attempt.provider !==
              payoutProvider.name
          )
        ) {
          throw review();
        }

        claim = {
          submit: false,

          provider_idempotency_key:
            attempt.idempotency_key,
        };
      } else {
        if (
          !["queued", "failed"].includes(
            payoutItem.status
          )
        ) {
          throw review();
        }

        await eligible(
          client,
          payoutItem
        );

        await verifySources(
          client,
          configuration
        );

        claim = await rpc(
          client,
          "clr_claim_payout_item",
          {
            p_item_id: key,
          }
        );

        if (
          typeof claim.submit !== "boolean" ||
          !text(
            claim.provider_idempotency_key
          )
        ) {
          throw review();
        }

        payoutItem = claim.item;

        if (
          !payoutItem ||
          payoutItem.id !== key
        ) {
          throw review();
        }

        if (payoutItem.status === "settled") {
          return safeItem(payoutItem);
        }
      }

      const request = requestFor(
        payoutItem,
        claim.provider_idempotency_key,
        configuration
      );

      try {
        let evidence = validateEvidence(
          await bounded(
            payoutProvider.lookup(request)
          ),
          request
        );

        if (
          claim.submit &&
          evidence.status === "not_found" &&
          evidence.definitive === true
        ) {
          // Recheck access/config immediately before
          // this attempt's sole submit.
          await config(
            client,
            true
          );

          await eligible(
            client,
            payoutItem
          );

          await bounded(
            payoutProvider.submit(request)
          );

          // A successful POST is not proof of settlement.
          // Retrieve provider truth.
          evidence = await bounded(
            payoutProvider.lookup(request)
          );
        }

        return await saveEvidence(
          client,
          payoutProvider,
          request,
          evidence
        );
      } catch (failure) {
        // A timeout may mean the transfer succeeded.
        // Never blindly resend it.
        //
        // If recording unknown also fails, SQL's processing
        // state still blocks a new submit. A later call
        // looks up the same attempt key.
        try {
          await unknown(
            client,
            key
          );
        } catch {
          // Preserve the claim.
        }

        if (failure instanceof PayoutError) {
          throw failure;
        }

        throw error(
          503,
          "PAYOUT_RECONCILIATION_REQUIRED",
          "The payout outcome must be checked with the provider before retrying."
        );
      }
    }
  );

  const getPayoutBatch = safe(
    async ({ batchId }) => {
      const key = id(batchId);

      const client = await bounded(
        getClient()
      );

      const batch = await read(
        client
          .from("clr_payout_batches")
          .select("*")
          .eq("id", key)
          .maybeSingle()
      );

      if (!batch) {
        throw error(
          404,
          "PAYOUT_BATCH_NOT_FOUND",
          "Payout batch not found."
        );
      }

      const items = await rows(() =>
        client
          .from("clr_payout_items")
          .select("*")
          .eq("batch_id", key)
          .order("id", {
            ascending: true,
          })
      );

      return {
        id: batch.id,

        batchKind: batch.batch_kind,

        poolPeriodId:
          batch.pool_period_id,

        status: batch.status,

        plannedCents:
          Number(batch.planned_cents),

        completedAt:
          batch.completed_at || null,

        items: items.map(safeItem),
      };
    }
  );

  return Object.freeze({
    preparePayoutBatch,
    processPayoutItem,
    getPayoutBatch,
  });
}

const defaultService = createPayouts();

export const preparePayoutBatch =
  defaultService.preparePayoutBatch;

export const processPayoutItem =
  defaultService.processPayoutItem;

export const getPayoutBatch =
  defaultService.getPayoutBatch;

export default defaultService;