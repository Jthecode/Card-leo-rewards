/**
 * File 47 — Card Leo Rewards administrator payout workflow.
 * Authorization: Bearer <verified Supabase administrator access token>.
 * Requires canManageRewards AND canViewAuditLogs.
 *
 * GET: view=batches|items|awards, batchId, memberId, status, after, limit (1..50).
 * POST JSON (confirm:true required):
 *   {action:"create_mirror",awardId,confirm:true}
 *   {action:"prepare_batch",requestKey,batchKind:"rewards"|"pool",poolPeriodId?,confirm:true}
 *   {action:"ready_item",itemId,confirm:true}
 *   {action:"process_item",itemId,confirm:true}
 *
 * Workflow: mirror open awards -> prepare/approve batch -> ready item -> process.
 * prepare_batch invokes File 9/SQL and APPROVES the batch; it is not a preview.
 * No request-supplied amounts, recipients, bank/card tokens or provider adapters.
 * Pool periods must already be approved; this endpoint never closes a period.
 * Processing/unknown items reconcile their saved attempt, without blind resend.
 */
import { authenticateAdmin, AdminAuthError, ADMIN_PERMISSION_GROUPS } from "../../lib/admin-auth.js";
import { createPayouts, PayoutError } from "../../lib/payouts.js";
import { createAllowanceRewards, AllowanceRewardsError } from "../../lib/allowance-rewards.js";
import { createFundAllowanceHandler } from "../cards/fund-allowance.js";
import { adminRateLimit } from "../../lib/rate-limit.js";
import { logRequestSuccess } from "../../lib/logger.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUIRED = ADMIN_PERMISSION_GROUPS.PAYOUTS;
const ITEM_STATUSES = ["queued", "processing", "settled", "failed", "unknown"];
const AWARD_STATUSES = ["held", "available", "reserved", "processing", "paid", "reversed"];
const AWARD_COLUMNS = "id,recipient_signup_id,award_kind,amount_cents,currency,status,hold_started_at,hold_release_at,pool_period_id,created_at";
const BATCH_STATUSES = ["draft", "approved", "processing", "completed", "failed"];
const ITEM_COLUMNS = "id,batch_id,award_id,recipient_signup_id,amount_cents,status,attempt_count,hold_release_at,settled_at,created_at";
const BATCH_COLUMNS = "id,batch_kind,pool_period_id,status,planned_cents,approved_at,completed_at,created_at";
const text = value => typeof value === "string" ? value.trim() : "";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const iso = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
class AdminPayoutError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const unavailable = () => new AdminPayoutError(503, "ADMIN_PAYOUTS_UNAVAILABLE", "Payout records or outcome could not be verified. Reload before taking another action.");
const review = () => new AdminPayoutError(409, "PAYOUT_REVIEW_REQUIRED", "This payout requires review. No replacement transfer was requested.");
function badRequest() { return new AdminPayoutError(400, "INVALID_PAYOUT_REQUEST", "Use a supported payout request with only the documented fields."); }
function id(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw badRequest();
  return value.toLowerCase();
}
function integer(value, positive = false) {
  if (!/^(0|[1-9]\d*)$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || (positive && Number(value) === 0)) throw unavailable();
  return Number(value);
}
function safeItem(row) {
  if (!row || ![row.id, row.batch_id, row.award_id, row.recipient_signup_id].every(value => UUID.test(text(value))) ||
      !ITEM_STATUSES.includes(row.status) || !iso(row.hold_release_at) || !iso(row.created_at) ||
      (row.status === "settled" && !iso(row.settled_at))) throw unavailable();
  return {
    id: row.id, batchId: row.batch_id, awardId: row.award_id, memberId: row.recipient_signup_id,
    amountCents: integer(row.amount_cents, true), currency: "USD", status: row.status,
    attemptCount: integer(row.attempt_count), holdReleaseAt: iso(row.hold_release_at),
    settledAt: iso(row.settled_at), createdAt: iso(row.created_at),
    settlementRecorded: row.status === "settled", providerSettlementVerifiedByThisRead: false,
  };
}
function safeBatch(row) {
  if (!row || !UUID.test(text(row.id)) || !["rewards", "pool"].includes(row.batch_kind) ||
      !BATCH_STATUSES.includes(row.status) || !iso(row.created_at) ||
      (row.batch_kind === "pool" ? !UUID.test(text(row.pool_period_id)) : row.pool_period_id != null) ||
      (["approved", "processing", "completed"].includes(row.status) && !iso(row.approved_at)) ||
      (row.status === "completed" && !iso(row.completed_at))) throw unavailable();
  return {
    id: row.id, batchKind: row.batch_kind, poolPeriodId: row.pool_period_id || null,
    status: row.status, plannedCents: integer(row.planned_cents), currency: "USD",
    approvedAt: iso(row.approved_at), completedAt: iso(row.completed_at), createdAt: iso(row.created_at),
  };
}
function safeAward(row) {
  if (!row || !UUID.test(text(row.id)) || !UUID.test(text(row.recipient_signup_id)) ||
      !AWARD_STATUSES.includes(row.status) || !["direct", "second_level", "bonus", "founder_pool"].includes(row.award_kind) ||
      row.currency !== "usd" || !iso(row.created_at)) throw unavailable();
  const amount = integer(row.amount_cents, true);
  const expected = { direct: 700, second_level: 100, bonus: 10000 }[row.award_kind];
  if ((expected && amount !== expected) || (row.award_kind === "founder_pool" && !UUID.test(text(row.pool_period_id)))) throw unavailable();
  return {
    id: row.id, memberId: row.recipient_signup_id, awardKind: row.award_kind,
    amountCents: amount, currency: "USD", status: row.status,
    holdStartedAt: iso(row.hold_started_at), holdReleaseAt: iso(row.hold_release_at),
    poolPeriodId: row.pool_period_id || null, createdAt: iso(row.created_at),
    payoutEligibilityVerified: false, providerSettlementVerifiedByThisRead: false,
  };
}
function filtersFor(query = {}) {
  if (!object(query) || Object.keys(query).some(key => !["view", "batchId", "memberId", "status", "after", "limit"].includes(key)) ||
      Object.values(query).some(value => typeof value !== "string" || !value)) throw badRequest();
  const view = query.view || "batches";
  if (!["batches", "items", "awards"].includes(view)) throw badRequest();
  if (view === "batches" && (query.batchId || query.memberId)) throw badRequest();
  if (view === "awards" && query.batchId) throw badRequest();
  if (query.status && !(view === "items" ? ITEM_STATUSES : view === "awards" ? AWARD_STATUSES : BATCH_STATUSES).includes(query.status)) throw badRequest();
  const limit = query.limit === undefined ? 25 : Number(query.limit);
  if ((query.limit !== undefined && !/^\d+$/.test(query.limit)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw badRequest();
  return { view, status: query.status || null, limit,
    batchId: query.batchId ? id(query.batchId) : null,
    memberId: query.memberId ? id(query.memberId) : null,
    after: query.after ? id(query.after) : null };
}
function actionFor(body) {
  if (!object(body) || body.confirm !== true) throw badRequest();
  const fields = {
    create_mirror: ["action", "awardId", "confirm"],
    prepare_batch: ["action", "requestKey", "batchKind", "poolPeriodId", "confirm"],
    ready_item: ["action", "itemId", "confirm"],
    process_item: ["action", "itemId", "confirm"],
  };
  if (!Object.hasOwn(fields, body.action) || Object.keys(body).some(key => !fields[body.action].includes(key))) throw badRequest();
  if (body.action === "create_mirror") return { action: body.action, awardId: id(body.awardId) };
  if (body.action !== "prepare_batch") return { action: body.action, itemId: id(body.itemId) };
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(text(body.requestKey)) ||
      !["rewards", "pool"].includes(body.batchKind) ||
      (body.batchKind === "rewards" && body.poolPeriodId != null)) throw badRequest();
  return { action: body.action, requestKey: text(body.requestKey), batchKind: body.batchKind,
    poolPeriodId: body.batchKind === "pool" ? id(body.poolPeriodId) : null };
}
function ownOrigin(req, env) {
  const configured = new URL(text(env.CARDLEO_SITE_URL || env.APP_BASE_URL) || "https://www.cardleorewards.com");
  if (configured.protocol !== "https:" || configured.username || configured.password) throw unavailable();
  const allowed = new Set([configured.origin, "https://cardleorewards.com", "https://www.cardleorewards.com"]);
  const origin = req.headers?.origin;
  const site = req.headers?.["sec-fetch-site"];
  if ((origin != null && (typeof origin !== "string" || !allowed.has(origin))) ||
      (!origin && site && !["same-origin", "none"].includes(site))) {
    throw new AdminPayoutError(403, "ORIGIN_NOT_ALLOWED", "Use the Card Leo administrator site.");
  }
  return configured.origin;
}
function virtualResponse() {
  return {
    statusCode: 200, body: null, writableEnded: false,
    setHeader() {},
    status(code) { if (!this.writableEnded) this.statusCode = code; return this; },
    json(body) { if (!this.writableEnded) { this.body = body; this.writableEnded = true; } return this; },
  };
}
export function createAdminPayoutsHandler({
  env = process.env, authenticate = authenticateAdmin, rateLimit = adminRateLimit,
  getClient = async () => (await import("../../lib/supabase-admin.js")).supabaseAdmin,
  getEntitlements = async memberId => (await import("../../lib/member-entitlements.js")).getMemberEntitlements(memberId),
  makePayouts = options => createPayouts(options),
  makeAllowances = options => createAllowanceRewards(options),
  makeFundingHandler = options => createFundAllowanceHandler(options),
  audit = (req, metadata) => logRequestSuccess(req, metadata),
  now = () => Date.now(), timeoutMs = 5000, actionTimeoutMs = 15000, runBudgetMs = 25000,
} = {}) {
  if (![timeoutMs, actionTimeoutMs, runBudgetMs].every(Number.isInteger) || timeoutMs < 1 || timeoutMs > 10000 ||
      actionTimeoutMs < timeoutMs || actionTimeoutMs > 30000 || runBudgetMs < actionTimeoutMs || runBudgetMs > 50000) {
    throw new TypeError("Invalid admin payout timeouts.");
  }
  return async function handler(req, res) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    const reply = (status, body) => res.status(status).json(body);
    if (!["GET", "POST"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST");
      return reply(405, { ok: false, success: false, code: "METHOD_NOT_ALLOWED" });
    }
    const deadline = Date.now() + runBudgetMs;
    let internalResponse;
    async function bounded(operation, limit = timeoutMs) {
      const remaining = Math.min(limit, deadline - Date.now());
      if (remaining <= 0) throw unavailable();
      let timer;
      try {
        return await Promise.race([Promise.resolve(operation), new Promise((_, reject) => {
          timer = setTimeout(() => reject(unavailable()), remaining);
        })]);
      } finally { clearTimeout(timer); }
    }
    async function read(query) {
      const result = await bounded(query.abortSignal(AbortSignal.timeout(timeoutMs)));
      if (result?.error) throw unavailable();
      return result?.data;
    }
    try {
      if (rateLimit(req, res)?.allowed === false) throw new AdminPayoutError(429, "ADMIN_RATE_LIMITED", "Too many requests. Please try again shortly.");
      const admin = await bounded(authenticate(req, { requiredPermissions: REQUIRED }));
      if (!UUID.test(text(admin?.id)) || !REQUIRED.every(key => admin.permissions?.[key] === true)) {
        throw new AdminPayoutError(403, "ADMIN_PERMISSION_REQUIRED", "Rewards management and audit access are required.");
      }
      const client = await bounded(getClient());
      async function configuration(sending = false) {
        const config = await read(client.from("clr_program_configuration")
          .select("financial_processing_enabled,payouts_enabled,expected_stripe_livemode").eq("id", 1).maybeSingle());
        if (!config || typeof config.financial_processing_enabled !== "boolean" || typeof config.payouts_enabled !== "boolean" ||
            (config.expected_stripe_livemode !== null && typeof config.expected_stripe_livemode !== "boolean")) throw unavailable();
        if (sending && (config.financial_processing_enabled !== true || config.payouts_enabled !== true ||
            typeof config.expected_stripe_livemode !== "boolean")) {
          throw new AdminPayoutError(503, "PAYOUTS_DISABLED_OR_UNCONFIGURED", "Financial processing, payouts and the expected environment must be configured first.");
        }
        return config;
      }
      async function itemFor(itemId) {
        const row = await read(client.from("clr_payout_items").select(ITEM_COLUMNS).eq("id", itemId).maybeSingle());
        if (!row) throw new AdminPayoutError(404, "PAYOUT_ITEM_NOT_FOUND", "Payout item not found.");
        if (row.id !== itemId) throw unavailable();
        safeItem(row);
        const batch = await read(client.from("clr_payout_batches").select(BATCH_COLUMNS).eq("id", row.batch_id).maybeSingle());
        safeBatch(batch);
        if (batch.id !== row.batch_id || !["approved", "processing", "completed"].includes(batch.status) ||
            (row.status === "queued" && batch.status === "completed")) throw review();
        return row;
      }
      async function mirrorFor(item) {
        const mirror = await read(client.from("allowance_transactions").select("id,member_id,status,metadata")
          .eq("member_id", item.recipient_signup_id)
          .contains("metadata", { clr_award_id: item.award_id, clr_protocol_version: 1, allowance_is_ledger_mirror: true }).maybeSingle());
        if (!mirror || !UUID.test(text(mirror.id)) || mirror.member_id !== item.recipient_signup_id ||
            mirror.metadata?.clr_award_id !== item.award_id || mirror.metadata?.clr_protocol_version !== 1 ||
            mirror.metadata?.allowance_is_ledger_mirror !== true) throw review();
        return mirror;
      }
      if (req.method === "GET") {
        const filters = filtersFor(req.query);
        if (req.body != null && (!object(req.body) || Object.keys(req.body).length)) throw badRequest();
        const config = await configuration();
        const isItems = filters.view === "items", isAwards = filters.view === "awards";
        let query = client.from(isItems ? "clr_payout_items" : isAwards ? "clr_reward_awards" : "clr_payout_batches")
          .select(isItems ? ITEM_COLUMNS : isAwards ? AWARD_COLUMNS : BATCH_COLUMNS).order("id", { ascending: true }).limit(filters.limit + 1);
        if (filters.batchId) query = query.eq("batch_id", filters.batchId);
        if (filters.memberId) query = query.eq("recipient_signup_id", filters.memberId);
        if (filters.status) query = query.eq("status", filters.status);
        if (filters.after) query = query.gt("id", filters.after);
        const raw = await read(query);
        if (!Array.isArray(raw) || raw.length > filters.limit + 1) throw unavailable();
        const seen = new Set();
        const all = raw.map(row => {
          const safe = isItems ? safeItem(row) : isAwards ? safeAward(row) : safeBatch(row);
          if (seen.has(safe.id) || (filters.batchId && safe.batchId !== filters.batchId) ||
              (filters.memberId && safe.memberId !== filters.memberId) || (filters.status && safe.status !== filters.status)) throw unavailable();
          seen.add(safe.id); return safe;
        });
        const rows = all.slice(0, filters.limit), hasMore = all.length > filters.limit;
        return reply(200, { ok: true, success: true, ledgerSource: "clr", readOnly: true, filters, rows,
          pagination: { limit: filters.limit, hasMore, nextCursor: hasMore ? rows.at(-1).id : null },
          configuration: { financialProcessingEnabled: config.financial_processing_enabled, payoutsEnabled: config.payouts_enabled,
            expectedStripeLivemode: config.expected_stripe_livemode },
          providerSettlementVerifiedByThisRead: false,
          requiresReview: rows.some(row => ["failed", "unknown"].includes(row.status)) });
      }
      const origin = ownOrigin(req, env);
      if (Object.keys(req.query || {}).length) throw badRequest();
      const action = actionFor(req.body);
      const reconciling = action.action === "process_item";
      let item = reconciling || action.action === "ready_item" ? await itemFor(action.itemId) : null;
      if (item?.status === "failed") throw review();
      const existingAttempt = item && ["processing", "unknown", "settled"].includes(item.status);
      await configuration(!existingAttempt);
      if (Date.now() >= deadline) throw unavailable();
      let result;
      if (action.action === "prepare_batch") {
        const service = makePayouts({ env, getClient: async () => client, getEntitlements, now, timeoutMs });
        const prepared = await bounded(service.preparePayoutBatch({
          idempotencyKey: `admin47:${action.requestKey}`, batchKind: action.batchKind, poolPeriodId: action.poolPeriodId,
        }), actionTimeoutMs);
        if (!UUID.test(text(prepared?.id))) throw unavailable();
        const batch = await read(client.from("clr_payout_batches").select(BATCH_COLUMNS).eq("id", prepared.id).maybeSingle());
        const safe = safeBatch(batch);
        if (safe.id !== prepared.id || safe.batchKind !== action.batchKind || safe.poolPeriodId !== action.poolPeriodId) throw review();
        result = { batch: safe, batchApproved: ["approved", "processing", "completed"].includes(safe.status), transferred: false };
      } else if (action.action === "create_mirror") {
        const award = await read(client.from("clr_reward_awards").select("id,recipient_signup_id,status")
          .eq("id", action.awardId).maybeSingle());
        if (!award || award.id !== action.awardId || !UUID.test(text(award.recipient_signup_id))) throw review();
        if (!["held", "available"].includes(award.status)) throw review();
        const service = makeAllowances({ getClient: async () => client, getEntitlements, now, timeoutMs });
        const created = await bounded(service.createAllowanceFromReward({
          memberId: award.recipient_signup_id, sourceRewardId: award.id,
        }), actionTimeoutMs);
        if (created?.success !== true || created.skipped || !UUID.test(text(created.allowance?.id)) ||
            created.allowance.memberId !== award.recipient_signup_id || created.allowance.ledgerAwardId !== award.id) throw review();
        result = { allowanceId: created.allowance.id, awardId: award.id, created: created.created === true, transferred: false };
      } else if (action.action === "ready_item") {
        if (item.status !== "queued") throw review();
        const mirror = await mirrorFor(item);
        const service = makeAllowances({ getClient: async () => client, getEntitlements, now, timeoutMs });
        const ready = await bounded(service.markAllowanceReadyToFund(mirror.id, { memberId: item.recipient_signup_id }), actionTimeoutMs);
        if (ready?.success !== true || ready.allowance?.id !== mirror.id || ready.allowance.memberId !== item.recipient_signup_id ||
            ready.allowance.payoutItemId !== item.id || ready.allowance.status !== "ready_to_fund") throw review();
        result = { itemId: item.id, allowanceId: mirror.id, ready: true, transferred: false };
      } else {
        const mirror = await mirrorFor(item);
        if (mirror.metadata.clr_payout_item_id !== item.id || (item.status === "queued" && mirror.status !== "ready_to_fund")) throw review();
        const funding = makeFundingHandler({ env, getClient: async () => client, getEntitlements, now,
          authenticate: async () => {
            const context = await bounded(getEntitlements(item.recipient_signup_id));
            if (context?.member?.id !== item.recipient_signup_id) throw review();
            return context;
          }, rateLimit: async () => ({ allowed: true }) });
        internalResponse = virtualResponse();
        await bounded(funding({ method: "POST", headers: { origin, "content-type": "application/json" },
          body: { allowanceTransactionId: mirror.id } }, internalResponse), actionTimeoutMs);
        const latest = await read(client.from("clr_payout_items").select(ITEM_COLUMNS)
          .eq("id", item.id).eq("recipient_signup_id", item.recipient_signup_id).maybeSingle());
        const safe = safeItem(latest);
        if (safe.id !== item.id || safe.memberId !== item.recipient_signup_id) throw unavailable();
        const responseOK = internalResponse.writableEnded && internalResponse.statusCode >= 200 &&
          internalResponse.statusCode < 300 && internalResponse.body?.ok === true;
        const settled = responseOK && internalResponse.body.funded === true && safe.status === "settled";
        const processing = responseOK && ["processing", "unknown"].includes(safe.status);
        if (!settled && !processing) throw review();
        result = { item: safe, allowanceId: mirror.id, funded: settled, processing,
          requiresReview: safe.status === "unknown", providerSettlementVerifiedByFundingWorkflow: settled };
      }
      try { await bounded(audit(req, { action: `admin_payouts_${action.action}`, adminId: admin.id,
        itemId: action.itemId || null, awardId: action.awardId || null, batchId: result.batch?.id || null })); }
      catch { /* An audit failure never resets a claim or repeats a transfer. */ }
      return reply(result.processing ? 202 : 200, { ok: true, success: true, action: action.action, ...result });
    } catch (error) {
      const safe = error instanceof AdminPayoutError || error instanceof AdminAuthError ||
        error instanceof PayoutError || error instanceof AllowanceRewardsError ? error : unavailable();
      if (safe.status === 401) res.setHeader("WWW-Authenticate", "Bearer");
      return reply(safe.status, { ok: false, success: false, code: safe.code, message: safe.message,
        reconciliationRequired: req.method === "POST" });
    } finally {
      // Blocks a delayed fresh submit after our internal request times out.
      // An already-sent transfer must be reconciled using its saved attempt.
      if (internalResponse) internalResponse.writableEnded = true;
    }
  };
}
export default createAdminPayoutsHandler();
