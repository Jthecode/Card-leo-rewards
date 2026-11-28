/**
 * Card Leo Rewards — File 44
 * Process existing approved payout items.
 *
 * GET /api/cron/process-payouts
 *
 * Authorization:
 * Bearer <CRON_SECRET>
 *
 * No request-selected:
 * - Members.
 * - Amounts.
 * - Dates.
 * - Batches.
 * - Provider adapters.
 *
 * This job does not:
 * - Prepare payout batches.
 * - Close pool periods.
 * - Approve allowance records.
 * - Choose payout dates.
 *
 * New transfers require an approved batch and
 * File 11's linked, ready allowance mirror.
 *
 * File 42 delegates atomic claims and payment
 * verification to File 9 and SQL.
 *
 * Processing and unknown transfers are reconciled
 * without blind resubmission.
 *
 * Scheduling is added separately in File 73.
 */

import crypto from "node:crypto";

import {
  createFundAllowanceHandler,
} from "../cards/fund-allowance.js";

import {
  logRequestSuccess,
} from "../../lib/logger.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

class PayoutJobError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "PayoutJobError";
    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new PayoutJobError(
    503,
    "PAYOUT_JOB_UNAVAILABLE",
    "The payout job could not verify its records. No replacement transfer should be created."
  );

function authorize(req, env) {
  const secret = text(
    env.CRON_SECRET
  );

  if (secret.length < 32) {
    throw new PayoutJobError(
      503,
      "CRON_NOT_CONFIGURED",
      "Configure a strong CRON_SECRET before running the payout job."
    );
  }

  const header =
    req.headers?.authorization ??
    req.headers?.Authorization;

  const match =
    typeof header === "string"
      ? /^Bearer ([^\s]+)$/.exec(header)
      : null;

  const digest = (value) =>
    crypto
      .createHash("sha256")
      .update(value)
      .digest();

  if (
    !match ||
    !crypto.timingSafeEqual(
      digest(match[1]),
      digest(secret)
    )
  ) {
    throw new PayoutJobError(
      401,
      "CRON_AUTH_REQUIRED",
      "Valid cron authorization is required."
    );
  }
}

function originFor(env) {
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

  return url.origin;
}

function batchSize(env) {
  if (
    env.CARDLEO_PAYOUT_CRON_BATCH_SIZE == null ||
    env.CARDLEO_PAYOUT_CRON_BATCH_SIZE === ""
  ) {
    return 5;
  }

  const value = text(
    env.CARDLEO_PAYOUT_CRON_BATCH_SIZE
  );

  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1 ||
    Number(value) > 20
  ) {
    throw new PayoutJobError(
      503,
      "PAYOUT_JOB_CONFIGURATION_REQUIRED",
      "The payout cron batch size must be between 1 and 20."
    );
  }

  return Number(value);
}

function virtualResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    writableEnded: false,

    setHeader(key, value) {
      if (!this.writableEnded) {
        this.headers[key] = value;
      }
    },

    status(code) {
      if (!this.writableEnded) {
        this.statusCode = code;
      }

      return this;
    },

    json(body) {
      if (!this.writableEnded) {
        this.body = body;
        this.writableEnded = true;
      }

      return this;
    },
  };
}

export function createProcessPayoutsHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getEntitlements = async (id) =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(id),

  createFundingHandler = (options) =>
    createFundAllowanceHandler(options),

  audit = (req, metadata) =>
    logRequestSuccess(req, metadata),

  now = () => Date.now(),

  databaseTimeoutMs = 5000,
  itemTimeoutMs = 15000,
  runBudgetMs = 25000,
} = {}) {
  if (
    ![
      databaseTimeoutMs,
      itemTimeoutMs,
      runBudgetMs,
    ].every(Number.isInteger) ||
    databaseTimeoutMs < 1 ||
    databaseTimeoutMs > 10000 ||
    itemTimeoutMs < 1 ||
    itemTimeoutMs > 30000 ||
    runBudgetMs < itemTimeoutMs ||
    runBudgetMs > 50000
  ) {
    throw new TypeError(
      "Invalid payout job timeouts."
    );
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
      "Authorization"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    const reject = (error) =>
      res.status(error.status).json({
        success: false,
        ok: false,
        code: error.code,
        message: error.message,
      });

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",
        "GET"
      );

      return reject(
        new PayoutJobError(
          405,
          "METHOD_NOT_ALLOWED",
          "Use GET with cron authorization."
        )
      );
    }

    const deadlineAt =
      Date.now() + runBudgetMs;

    async function bounded(
      task,
      timeout = databaseTimeoutMs
    ) {
      const remaining = Math.min(
        timeout,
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
          AbortSignal.timeout(
            databaseTimeoutMs
          )
        )
      );

      if (result?.error) {
        throw unavailable();
      }

      return result?.data;
    }

    try {
      authorize(req, env);

      if (
        Object.keys(req.query || {}).length ||
        (
          req.body != null &&
          (
            typeof req.body !== "object" ||
            Array.isArray(req.body) ||
            Object.keys(req.body).length
          )
        )
      ) {
        throw new PayoutJobError(
          400,
          "INVALID_PAYOUT_JOB_REQUEST",
          "The payout job accepts no filters, actions or payment instructions."
        );
      }

      const origin = originFor(env);
      const limit = batchSize(env);
      const started = now();

      if (!Number.isFinite(started)) {
        throw unavailable();
      }

      const client = await bounded(
        getClient()
      );

      const config = await read(
        client
          .from("clr_program_configuration")
          .select(
            "financial_processing_enabled,payouts_enabled,expected_stripe_livemode"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        typeof config?.expected_stripe_livemode !==
          "boolean" ||
        typeof config.financial_processing_enabled !==
          "boolean" ||
        typeof config.payouts_enabled !==
          "boolean"
      ) {
        throw new PayoutJobError(
          503,
          "PAYOUT_ENVIRONMENT_NOT_CONFIGURED",
          "Configure the payout environment before running this job."
        );
      }

      const sendingEnabled =
        config.financial_processing_enabled &&
        config.payouts_enabled;

      const reconciliationLimit =
        sendingEnabled
          ? Math.max(
              1,
              Math.floor(limit / 2)
            )
          : limit;

      const reconciling = await read(
        client
          .from("clr_payout_items")
          .select(
            "id,batch_id,award_id,recipient_signup_id,status"
          )
          .in("status", [
            "processing",
            "unknown",
          ])
          .order("created_at", {
            ascending: true,
          })
          .order("id", {
            ascending: true,
          })
          .limit(
            reconciliationLimit + 1
          )
      );

      if (!Array.isArray(reconciling)) {
        throw unavailable();
      }

      const items = reconciling.slice(
        0,
        reconciliationLimit
      );

      let hasMoreCandidates =
        reconciling.length >
        reconciliationLimit;

      if (
        sendingEnabled &&
        items.length < limit
      ) {
        const remaining =
          limit - items.length;

        const queued = await read(
          client
            .from("clr_payout_items")
            .select(
              "id,batch_id,award_id,recipient_signup_id,status"
            )
            .eq("status", "queued")
            .order("created_at", {
              ascending: true,
            })
            .order("id", {
              ascending: true,
            })
            .limit(remaining + 1)
        );

        if (!Array.isArray(queued)) {
          throw unavailable();
        }

        hasMoreCandidates ||=
          queued.length > remaining;

        items.push(
          ...queued.slice(0, remaining)
        );
      }

      const seen = new Set();

      for (const item of items) {
        if (
          ![
            item.id,
            item.batch_id,
            item.award_id,
            item.recipient_signup_id,
          ].every(
            (value) =>
              UUID.test(value || "")
          ) ||
          ![
            "queued",
            "processing",
            "unknown",
          ].includes(item.status) ||
          seen.has(item.id)
        ) {
          throw unavailable();
        }

        seen.add(item.id);
      }

      const results = [];

      let stoppedForTime = false;

      for (const item of items) {
        if (
          deadlineAt - Date.now() <
          itemTimeoutMs +
            Math.min(
              databaseTimeoutMs,
              1000
            )
        ) {
          stoppedForTime = true;
          break;
        }

        let output;

        try {
          const batch = await read(
            client
              .from("clr_payout_batches")
              .select(
                "id,batch_kind,status,approved_at,pool_period_id"
              )
              .eq("id", item.batch_id)
              .maybeSingle()
          );

          if (
            !batch ||
            batch.id !== item.batch_id ||
            ![
              "rewards",
              "pool",
            ].includes(batch.batch_kind) ||
            ![
              "approved",
              "processing",
            ].includes(batch.status) ||
            !Number.isFinite(
              Date.parse(
                batch.approved_at
              )
            )
          ) {
            results.push({
              itemId: item.id,

              outcome:
                "review_required",

              code:
                "PAYOUT_BATCH_REVIEW_REQUIRED",
            });

            continue;
          }

          if (
            batch.batch_kind === "pool" &&
            !UUID.test(
              batch.pool_period_id || ""
            )
          ) {
            results.push({
              itemId: item.id,

              outcome:
                "review_required",

              code:
                "POOL_PERIOD_REVIEW_REQUIRED",
            });

            continue;
          }

          const allowance = await read(
            client
              .from("allowance_transactions")
              .select(
                "id,member_id,status,metadata"
              )
              .eq(
                "member_id",
                item.recipient_signup_id
              )
              .contains("metadata", {
                clr_award_id:
                  item.award_id,

                clr_payout_item_id:
                  item.id,

                clr_protocol_version: 1,

                allowance_is_ledger_mirror:
                  true,
              })
              .maybeSingle()
          );

          if (
            !allowance ||
            !UUID.test(
              allowance.id || ""
            ) ||
            allowance.member_id !==
              item.recipient_signup_id ||
            allowance.metadata?.clr_award_id !==
              item.award_id ||
            allowance.metadata?.clr_payout_item_id !==
              item.id ||
            allowance.metadata?.clr_protocol_version !==
              1 ||
            allowance.metadata?.allowance_is_ledger_mirror !==
              true ||
            (
              item.status === "queued" &&
              allowance.status !==
                "ready_to_fund"
            )
          ) {
            results.push({
              itemId: item.id,

              outcome:
                "review_required",

              code:
                "READY_ALLOWANCE_MIRROR_REQUIRED",
            });

            continue;
          }

          /*
           * Resolve the saved recipient through the trusted server
           * entitlement service.
           *
           * No user cookie, request-selected member ID, or
           * forwarded cron secret authenticates this internal call.
           */
          const funding =
            createFundingHandler({
              env,

              getClient:
                async () => client,

              getEntitlements,

              authenticate:
                async () => {
                  const context =
                    await bounded(
                      getEntitlements(
                        item.recipient_signup_id
                      )
                    );

                  if (
                    context?.member?.id !==
                    item.recipient_signup_id
                  ) {
                    throw unavailable();
                  }

                  return context;
                },

              // The outer request already passed cron authorization.
              rateLimit:
                async () => ({
                  allowed: true,
                }),

              now,
            });

          output = virtualResponse();

          await bounded(
            funding(
              {
                method: "POST",

                headers: {
                  origin,

                  "content-type":
                    "application/json",
                },

                body: {
                  allowanceTransactionId:
                    allowance.id,
                },
              },
              output
            ),
            itemTimeoutMs
          );

          if (
            !output.writableEnded ||
            !output.body
          ) {
            throw unavailable();
          }

          const latest = await read(
            client
              .from("clr_payout_items")
              .select(
                "id,recipient_signup_id,status"
              )
              .eq("id", item.id)
              .eq(
                "recipient_signup_id",
                item.recipient_signup_id
              )
              .maybeSingle()
          );

          if (
            latest?.id !== item.id ||
            latest.recipient_signup_id !==
              item.recipient_signup_id
          ) {
            throw unavailable();
          }

          const responseOK =
            output.statusCode >= 200 &&
            output.statusCode < 300 &&
            output.body.ok === true;

          const outcome =
            responseOK &&
            latest.status === "settled" &&
            output.body.funded === true
              ? "settled"
              : responseOK &&
                  latest.status ===
                    "processing"
                ? "processing"
                : [
                    "processing",
                    "unknown",
                    "settled",
                  ].includes(latest.status)
                  ? "reconciliation_required"
                  : "review_required";

          results.push({
            itemId: item.id,
            outcome,

            canonicalPayoutStatus:
              latest.status,

            code:
              outcome === "settled" ||
              outcome === "processing"
                ? null
                : "PAYOUT_REVIEW_REQUIRED",
          });
        } catch {
          /*
           * Do not:
           * - Change claims.
           * - Release reservations.
           * - Retry provider POSTs.
           */
          results.push({
            itemId: item.id,

            outcome:
              "reconciliation_required",

            code:
              "PAYOUT_OUTCOME_UNVERIFIED",
          });
        } finally {
          /*
           * If an internal call timed out, File 42's canSubmit
           * gate blocks a later fresh POST.
           *
           * An already-sent transfer must be reconciled.
           */
          if (output) {
            output.writableEnded = true;
          }
        }
      }

      const counts = {
        settled: 0,
        processing: 0,
        reconciliationRequired: 0,
        reviewRequired: 0,
      };

      for (const result of results) {
        if (
          result.outcome === "settled"
        ) {
          counts.settled++;
        } else if (
          result.outcome === "processing"
        ) {
          counts.processing++;
        } else if (
          result.outcome ===
            "reconciliation_required"
        ) {
          counts.reconciliationRequired++;
        } else {
          counts.reviewRequired++;
        }
      }

      const requiresReview =
        counts.reviewRequired > 0 ||
        counts.reconciliationRequired > 0;

      try {
        await bounded(
          audit(req, {
            scope: "process_payouts",
            processed: results.length,
            ...counts,
            stoppedForTime,
          })
        );
      } catch {
        // Logging failure never repeats a money-moving operation.
      }

      return res.status(200).json({
        success: true,
        ok: true,

        message:
          "Payout job finished. Review item outcomes; processing is not settlement confirmation.",

        data: {
          ledgerSource: "clr",

          newSubmissionsEnabled:
            sendingEnabled,

          reconciliationOnly:
            !sendingEnabled,

          candidatesSelected:
            items.length,

          processed:
            results.length,

          notStarted:
            items.length -
            results.length,

          hasMoreCandidates,
          stoppedForTime,
          requiresReview,

          counts,
          results,

          batchesPrepared: 0,
          poolPeriodsClosed: 0,

          note:
            "Only prepared payouts with linked allowance mirrors are processed. No payout schedule or founder share is inferred.",

          startedAt:
            new Date(
              started
            ).toISOString(),
        },
      });
    } catch (error) {
      if (
        error instanceof PayoutJobError
      ) {
        if (error.status === 401) {
          res.setHeader(
            "WWW-Authenticate",
            "Bearer"
          );
        }

        return reject(error);
      }

      return reject(
        unavailable()
      );
    }
  };
}

export default createProcessPayoutsHandler();