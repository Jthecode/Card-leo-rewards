/**
 * File 48 — Card Leo Rewards admin overview.
 *
 * GET only; verified administrator bearer token required (File 4).
 * Retains dashboard sections/aliases; money comes from the CLR ledger.
 * All amounts are USD cents internally.
 * Missing data is null, never fake zero.
 *
 * No charges, activation, awards, provider transfers or emails occur here.
 */

import {
  authenticateAdmin,
  AdminAuthError,
  ADMIN_PERMISSION_GROUPS,
} from "../../lib/admin-auth.js";

import {
  createMemberEntitlements,
} from "../../lib/member-entitlements.js";

import {
  createGrowthPoolService,
} from "../../lib/growth-pool.js";

import {
  PROGRAM_RULES,
  US_STATE_CODES,
} from "../../lib/program-rules.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

import {
  logRequestSuccess,
} from "../../lib/logger.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REQUIRED = [
  ...new Set([
    ...ADMIN_PERMISSION_GROUPS.FOUNDERS,
    ...ADMIN_PERMISSION_GROUPS.REPORTS,
  ]),
];

const OPEN_SUPPORT = new Set([
  "open",
  "in_progress",
  "in progress",
  "waiting",
  "waiting_on_member",
  "pending",
  "new",
]);

const OCCUPIED = [
  "held",
  "checkout_created",
  "payment_pending",
  "paid",
];

const AWARD_STATUSES = [
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
];

const ITEM_STATUSES = [
  "queued",
  "processing",
  "settled",
  "failed",
  "unknown",
];

const text = (value) =>
  typeof value === "string" ? value.trim() : "";

const lower = (value) =>
  text(value).toLowerCase();

const iso = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const dollars = (value) =>
  value == null ? null : value / 100;

const title = (value) =>
  text(value)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

class OverviewError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new OverviewError(
    503,
    "ADMIN_OVERVIEW_UNAVAILABLE",
    "The admin overview could not verify its records. Please try again later."
  );

function integer(value, signed = false) {
  if (
    !/^-?\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    (!signed && Number(value) < 0)
  ) {
    throw unavailable();
  }

  return Number(value);
}

function sum(rows, field) {
  return rows.reduce((total, row) => {
    const next = total + integer(row[field]);

    if (!Number.isSafeInteger(next)) {
      throw unavailable();
    }

    return next;
  }, 0);
}

function unknown(extra = {}) {
  return {
    available: false,
    status: "unavailable",
    ...extra,
  };
}

function fullName(row) {
  return (
    text(row.full_name) ||
    [
      text(row.first_name),
      text(row.last_name),
    ]
      .filter(Boolean)
      .join(" ")
  );
}

/**
 * Read-only adapter lets the existing entitlement and pool services
 * evaluate the same fetched records without issuing several database
 * reads per member.
 *
 * It exposes no insert/update/delete/RPC methods.
 */
function snapshotClient(tables) {
  const indexes = new Map();

  function indexFor(table, key, source) {
    const name = `${table}:${key}`;

    if (!indexes.has(name)) {
      const index = new Map();

      for (const row of source) {
        if (!index.has(row[key])) {
          index.set(row[key], []);
        }

        index.get(row[key]).push(row);
      }

      indexes.set(name, index);
    }

    return indexes.get(name);
  }

  return {
    from(table) {
      const source = tables[table];

      if (!Array.isArray(source)) {
        throw unavailable();
      }

      let rows = source;
      let start = 0;
      let end = null;
      let limit = null;
      let single = false;

      const query = {
        select() {
          return query;
        },

        eq(key, value) {
          rows =
            rows === source
              ? indexFor(table, key, source).get(value) || []
              : rows.filter((row) => row[key] === value);

          return query;
        },

        in(key, values) {
          rows = rows.filter((row) =>
            values.includes(row[key])
          );

          return query;
        },

        order(key, options = {}) {
          rows = [...rows].sort(
            (a, b) =>
              String(a[key]).localeCompare(String(b[key])) *
              (options.ascending === false ? -1 : 1)
          );

          return query;
        },

        range(first, last) {
          start = first;
          end = last + 1;
          return query;
        },

        limit(value) {
          limit = value;
          return query;
        },

        maybeSingle() {
          single = true;
          return query;
        },

        abortSignal() {
          return query;
        },

        then(resolve, reject) {
          let result = rows.slice(
            start,
            end ?? undefined
          );

          if (limit != null) {
            result = result.slice(0, limit);
          }

          return Promise.resolve(
            single && result.length > 1
              ? {
                  error: {
                    code: "DUPLICATE_RECORD",
                  },
                }
              : {
                  data: single
                    ? result[0] || null
                    : result,
                }
          ).then(resolve, reject);
        },
      };

      return query;
    },
  };
}

function summarizeAwards(awards, items) {
  if (!awards || !items) {
    throw unavailable();
  }

  const balances = Object.fromEntries(
    AWARD_STATUSES.map((status) => [status, 0])
  );

  const amounts = Object.fromEntries(
    ITEM_STATUSES.map((status) => [status, 0])
  );

  const counts = Object.fromEntries(
    ITEM_STATUSES.map((status) => [status, 0])
  );

  const byAward = new Map();

  for (const award of awards) {
    const amount = integer(award.amount_cents);

    if (
      !UUID.test(text(award.id)) ||
      !UUID.test(text(award.recipient_signup_id)) ||
      byAward.has(award.id) ||
      !AWARD_STATUSES.includes(award.status) ||
      award.currency !== "usd" ||
      amount <= 0 ||
      ![
        "direct",
        "second_level",
        "bonus",
        "founder_pool",
      ].includes(award.award_kind)
    ) {
      throw unavailable();
    }

    const expected = {
      direct: 700,
      second_level: 100,
      bonus: 10000,
    }[award.award_kind];

    if (expected && amount !== expected) {
      throw unavailable();
    }

    byAward.set(award.id, award);

    balances[award.status] += amount;

    if (
      !Number.isSafeInteger(
        balances[award.status]
      )
    ) {
      throw unavailable();
    }
  }

  let requiresReview = false;

  const paidAwards = new Set();
  const claimedAwards = new Set();

  for (const item of items) {
    const award = byAward.get(item.award_id);
    const amount = integer(item.amount_cents);

    if (
      !UUID.test(text(item.id)) ||
      !ITEM_STATUSES.includes(item.status) ||
      !award ||
      claimedAwards.has(item.award_id) ||
      item.recipient_signup_id !==
        award.recipient_signup_id ||
      amount !== integer(award.amount_cents)
    ) {
      throw unavailable();
    }

    claimedAwards.add(item.award_id);

    amounts[item.status] += amount;
    counts[item.status] += 1;

    if (
      !Number.isSafeInteger(
        amounts[item.status]
      )
    ) {
      throw unavailable();
    }

    if (item.status === "settled") {
      paidAwards.add(award.id);

      if (
        !iso(item.settled_at) ||
        award.status !== "paid"
      ) {
        requiresReview = true;
      }
    }

    if (
      ["failed", "unknown"].includes(item.status)
    ) {
      requiresReview = true;
    }
  }

  if (
    awards.some(
      (award) =>
        award.status === "paid" &&
        !paidAwards.has(award.id)
    )
  ) {
    requiresReview = true;
  }

  const netAwards = awards.filter(
    (award) => award.status !== "reversed"
  );

  const referralAwards = netAwards.filter(
    (award) =>
      ["direct", "second_level"].includes(
        award.award_kind
      )
  );

  return {
    balances,
    requiresReview,

    referralEarnedCents:
      sum(referralAwards, "amount_cents"),

    heldReferralCount:
      referralAwards.filter(
        (award) => award.status === "held"
      ).length,

    bonusEarnedCents:
      sum(
        netAwards.filter(
          (award) => award.award_kind === "bonus"
        ),
        "amount_cents"
      ),

    founderPoolEarnedCents:
      sum(
        netAwards.filter(
          (award) =>
            award.award_kind === "founder_pool"
        ),
        "amount_cents"
      ),

    payouts: {
      available: true,
      ledgerSource: "clr",
      counts,
      amountsCents: amounts,
      settledCents: amounts.settled,
      providerCashBalanceCents: null,
      providerSettlementVerified: false,
      requiresReview,
    },
  };
}

function summarizePayments(payments) {
  if (!payments) {
    throw unavailable();
  }

  const kinds = Object.fromEntries(
    [
      "enrollment",
      "monthly",
      "arrears",
      "founder",
    ].map((kind) => [
      kind,
      {
        count: 0,
        collectedCents: 0,
        refundedCents: 0,
      },
    ])
  );

  let requiresReview = false;

  for (const payment of payments) {
    if (
      !kinds[payment.payment_kind] ||
      payment.currency !== "usd" ||
      ![
        "pending",
        "paid",
        "failed",
        "canceled",
        "partially_refunded",
        "refunded",
        "disputed",
      ].includes(payment.status)
    ) {
      throw unavailable();
    }

    const collected = integer(
      payment.collected_cents
    );

    const refunded = integer(
      payment.refunded_cents
    );

    const expected = integer(
      payment.expected_cents
    );

    if (
      refunded > collected ||
      collected > expected ||
      expected < 1 ||
      (
        payment.payment_kind === "enrollment" &&
        expected !== 2500
      ) ||
      (
        payment.payment_kind === "monthly" &&
        expected !== 2000
      ) ||
      (
        payment.payment_kind === "founder" &&
        expected !== 100000
      ) ||
      (
        payment.payment_kind === "arrears" &&
        expected % 2000 !== 0
      ) ||
      (
        payment.status === "paid" &&
        (
          collected !== expected ||
          refunded !== 0 ||
          !iso(payment.paid_at)
        )
      )
    ) {
      throw unavailable();
    }

    const kind = kinds[payment.payment_kind];

    kind.count += 1;
    kind.collectedCents += collected;
    kind.refundedCents += refunded;

    if (
      !Number.isSafeInteger(kind.collectedCents) ||
      !Number.isSafeInteger(kind.refundedCents)
    ) {
      throw unavailable();
    }

    if (
      [
        "disputed",
        "partially_refunded",
        "refunded",
      ].includes(payment.status)
    ) {
      requiresReview = true;
    }
  }

  const collected = sum(
    Object.values(kinds),
    "collectedCents"
  );

  const refunded = sum(
    Object.values(kinds),
    "refundedCents"
  );

  return {
    available: true,
    ledgerSource: "clr_payments",
    currency: "USD",
    kinds,
    collectedCents: collected,
    refundedCents: refunded,
    recordedNetCents: collected - refunded,
    providerCashBalanceCents: null,
    providerVerificationPerformed: false,
    requiresReview,
  };
}

function buildCapacity(reservations) {
  if (!reservations) {
    throw unavailable();
  }

  const states = new Map(
    US_STATE_CODES.map((state) => [
      state,
      {
        stateCode: state,
        maximumFounders: 100,
        paidSeats: 0,
        reservedSeats: 0,
        availableSpots: 100,
      },
    ])
  );

  const seats = new Set();
  const owners = new Set();

  for (
    const row of reservations.filter(
      (reservation) =>
        OCCUPIED.includes(reservation.status)
    )
  ) {
    const seat =
      `${row.state_code}:${row.seat_number}`;

    if (
      !states.has(row.state_code) ||
      !Number.isInteger(row.seat_number) ||
      row.seat_number < 1 ||
      row.seat_number > 100 ||
      !UUID.test(text(row.signup_id)) ||
      seats.has(seat) ||
      owners.has(row.signup_id)
    ) {
      throw unavailable();
    }

    seats.add(seat);
    owners.add(row.signup_id);

    const state = states.get(
      row.state_code
    );

    state[
      row.status === "paid"
        ? "paidSeats"
        : "reservedSeats"
    ] += 1;

    state.availableSpots -= 1;
  }

  const rows = [...states.values()];

  return {
    available: true,
    maximumPerState: 100,
    maximumSeats: 5000,
    states: rows,

    paidSeats: rows.reduce(
      (total, row) => total + row.paidSeats,
      0
    ),

    reservedSeats: rows.reduce(
      (total, row) => total + row.reservedSeats,
      0
    ),

    availableSpots: rows.reduce(
      (total, row) => total + row.availableSpots,
      0
    ),

    basis:
      "occupied_reservations_not_active_memberships",

    elapsedReservationsRemainOccupied: true,
  };
}

export function createAdminOverviewHandler({
  authenticate = authenticateAdmin,

  rateLimit = adminRateLimit,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  audit = (req, metadata) =>
    logRequestSuccess(req, metadata),

  now = () => Date.now(),

  timeoutMs = 5000,

  runBudgetMs = 25000,

  maximumRows = 50000,
} = {}) {
  if (
    ![
      timeoutMs,
      runBudgetMs,
      maximumRows,
    ].every(Number.isInteger) ||
    timeoutMs < 1 ||
    timeoutMs > 10000 ||
    runBudgetMs < timeoutMs ||
    runBudgetMs > 50000 ||
    maximumRows < 500 ||
    maximumRows > 100000
  ) {
    throw new TypeError(
      "Invalid overview limits."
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

    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Vercel-CDN-Cache-Control", "no-store");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");

    const reply = (status, body) =>
      res.status(status).json(body);

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return reply(405, {
        success: false,
        ok: false,
        code: "METHOD_NOT_ALLOWED",
      });
    }

    const deadline = Date.now() + runBudgetMs;

    async function bounded(operation) {
      const remaining = Math.min(
        timeoutMs,
        deadline - Date.now()
      );

      if (remaining <= 0) {
        throw unavailable();
      }

      let timer;

      try {
        return await Promise.race([
          Promise.resolve(operation),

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

    try {
      if (
        rateLimit(req, res)?.allowed === false
      ) {
        throw new OverviewError(
          429,
          "ADMIN_RATE_LIMITED",
          "Too many requests. Please try again shortly."
        );
      }

      const admin = await bounded(
        authenticate(req, {
          requiredPermissions: REQUIRED,
        })
      );

      if (
        !UUID.test(text(admin?.id)) ||
        !REQUIRED.every(
          (key) =>
            admin.permissions?.[key] === true
        )
      ) {
        throw new OverviewError(
          403,
          "ADMIN_PERMISSION_REQUIRED",
          "Member management, rewards management and audit access are required."
        );
      }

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
        throw new OverviewError(
          400,
          "INVALID_OVERVIEW_REQUEST",
          "The overview accepts no request-selected members, amounts or actions."
        );
      }

      const timestamp = now();

      if (!Number.isFinite(timestamp)) {
        throw unavailable();
      }

      const client = await bounded(
        getClient()
      );

      const moduleStatus = {};

      async function rows(
        table,
        key = "id",
        limit = null
      ) {
        const result = [];
        const seen = new Set();

        let cursor = null;

        for (;;) {
          let query = client
            .from(table)
            .select("*")
            .order(key, {
              ascending: true,
            })
            .limit(limit || 500);

          if (cursor) {
            query = query.gt(
              key,
              cursor
            );
          }

          const response = await bounded(
            query.abortSignal(
              AbortSignal.timeout(timeoutMs)
            )
          );

          if (
            response.error ||
            !Array.isArray(response.data)
          ) {
            throw unavailable();
          }

          for (const row of response.data) {
            if (
              !UUID.test(text(row[key])) ||
              seen.has(row[key])
            ) {
              throw unavailable();
            }

            seen.add(row[key]);
            result.push(row);
          }

          if (
            result.length > maximumRows
          ) {
            throw unavailable();
          }

          if (
            limit ||
            response.data.length < 500
          ) {
            return result;
          }

          cursor = response.data.at(-1)[key];
        }
      }

      const definitions = [
        ["signups", "id"],
        ["clr_founder_memberships", "signup_id"],
        ["clr_founder_reservations", "id"],
        ["clr_payments", "id"],
        ["clr_monthly_allocations", "id"],
        ["clr_reward_awards", "id"],
        ["clr_payout_items", "id"],
        ["clr_referral_links", "recruited_signup_id"],
        ["member_cards", "id"],
        ["support_tickets", "id"],
      ];

      const reads = await Promise.allSettled(
        definitions.map(([table, key]) =>
          table === "support_tickets" &&
          admin.permissions.canManageSupport !== true
            ? Promise.reject(unavailable())
            : rows(table, key)
        )
      );

      const tables = {};

      definitions.forEach(([table], index) => {
        const result = reads[index];

        tables[table] =
          result.status === "fulfilled"
            ? result.value
            : null;

        moduleStatus[table] =
          result.status === "fulfilled"
            ? "available"
            : "unavailable";
      });

      const members = tables.signups;

      if (!members) {
        throw unavailable();
      }

      const snapshot = snapshotClient(tables);
      const contexts = new Map();

      let membershipVerified = true;

      if (
        [
          "clr_founder_memberships",
          "clr_founder_reservations",
          "clr_payments",
        ].some((table) => !tables[table])
      ) {
        membershipVerified = false;
      }

      if (membershipVerified) {
        const service = createMemberEntitlements({
          getClient: async () => snapshot,
          now: () => timestamp,
          timeoutMs,
        });

        for (
          let offset = 0;
          offset < members.length;
          offset += 100
        ) {
          const batch = await Promise.allSettled(
            members
              .slice(offset, offset + 100)
              .map((member) =>
                service.getMemberEntitlements(
                  member.id
                )
              )
          );

          batch.forEach((result, index) => {
            const member =
              members[offset + index];

            if (
              result.status !== "fulfilled" ||
              result.value?.member?.id !== member.id
            ) {
              membershipVerified = false;
            } else {
              contexts.set(
                member.id,
                result.value
              );
            }
          });

          if (Date.now() >= deadline) {
            throw unavailable();
          }
        }
      }

      const active = membershipVerified
        ? [...contexts.values()].filter(
            (context) =>
              context.entitlements.canUseBenefits
          )
        : null;

      const regularActive =
        active?.filter(
          (context) =>
            context.entitlements.membershipType ===
            "regular"
        ) || null;

      const activeFounders =
        active?.filter(
          (context) =>
            context.entitlements.isLifetimeFounder
        ) || null;

      const pending = membershipVerified
        ? [...contexts.values()].filter(
            (context) =>
              context.entitlements.membershipType ===
                "regular" &&
              context.entitlements.reason ===
                "MEMBERSHIP_PAYMENT_REQUIRED"
          ).length
        : null;

      const monthlyCents = regularActive
        ? regularActive.length *
          PROGRAM_RULES.regular.monthlyCents
        : null;

      if (
        monthlyCents !== null &&
        !Number.isSafeInteger(monthlyCents)
      ) {
        throw unavailable();
      }

      const memberSummary = {
        available: membershipVerified,
        total: members.length,

        activePaid: active?.length ?? null,
        activeMembers: active?.length ?? null,
        active_members: active?.length ?? null,

        activeRegularMembers:
          regularActive?.length ?? null,

        activeLifetimeFounders:
          activeFounders?.length ?? null,

        pendingPayment: pending,
        pendingPayments: pending,
        pending_payments: pending,

        monthlyRevenue:
          dollars(monthlyCents),

        monthly_revenue:
          dollars(monthlyCents),

        monthlyFee: 20,

        basis:
          "central_member_entitlements",

        paidAliasMeansBenefitsActive:
          true,

        providerPaymentVerificationPerformed:
          false,
      };

      const recentSignups = [...members]
        .sort(
          (a, b) =>
            String(b.created_at).localeCompare(
              String(a.created_at)
            ) ||
            a.id.localeCompare(b.id)
        )
        .slice(0, 8)
        .map((member) => {
          const entitlement =
            contexts.get(member.id)?.entitlements;

          return {
            id: member.id,
            email: lower(member.email),
            firstName: text(member.first_name),
            lastName: text(member.last_name),
            fullName: fullName(member),

            status: text(member.status),
            statusLabel: title(member.status || "new"),

            paymentStatus:
              text(member.payment_status),

            membershipStatus:
              text(member.membership_status),

            accessPerksReady:
              member.access_perks_ready === true,

            accessMemberStatus:
              text(member.access_member_status),

            membershipType:
              entitlement?.membershipType || null,

            benefitsActive:
              entitlement?.canUseBenefits ?? null,

            lifetimeFounderVerified:
              entitlement?.isLifetimeFounder ?? null,

            founderState:
              entitlement?.founderState || null,

            founderSeatNumber:
              entitlement?.founderSeatNumber || null,

            createdAt:
              iso(member.created_at),
          };
        });

      let paymentSummary = null;
      let financial = null;
      let config = null;

      let growthPool = unknown({
        balance: null,
        balanceCents: null,
        totalContributed: null,
        totalMembersContributed: null,

        ledger: unknown({
          contributionCount: null,
          uniqueMembers: null,
          totalCents: null,
          total: null,
        }),

        reconciliation: {
          matches: null,
          difference: null,
          providerCashBalanceVerified: false,
        },
      });

      try {
        const response = await bounded(
          client
            .from("clr_program_configuration")
            .select(
              "financial_processing_enabled,payouts_enabled," +
                "expected_stripe_livemode,pool_payout_interval_months," +
                "approved_at"
            )
            .eq("id", 1)
            .maybeSingle()
            .abortSignal(
              AbortSignal.timeout(timeoutMs)
            )
        );

        if (
          response.error ||
          !response.data ||
          typeof response.data.financial_processing_enabled !==
            "boolean" ||
          typeof response.data.payouts_enabled !==
            "boolean" ||
          response.data.pool_payout_interval_months !== 3
        ) {
          throw unavailable();
        }

        config = response.data;

        if (
          typeof config.expected_stripe_livemode !==
          "boolean"
        ) {
          throw unavailable();
        }

        if (
          !tables.clr_payments ||
          tables.clr_payments.some(
            (payment) =>
              payment.livemode !==
              config.expected_stripe_livemode
          )
        ) {
          throw unavailable();
        }

        paymentSummary = summarizePayments(
          tables.clr_payments
        );

        financial = summarizeAwards(
          tables.clr_reward_awards,
          tables.clr_payout_items
        );
      } catch {
        financial = null;
        paymentSummary = null;
      }

      if (
        financial &&
        tables.clr_monthly_allocations &&
        tables.clr_payments
      ) {
        try {
          const poolService =
            createGrowthPoolService({
              getClient: async () => snapshot,
              timeoutMs,
            });

          const totals = await bounded(
            poolService.getGrowthPoolTotals()
          );

          if (
            totals.source !== "clr_monthly_allocations" ||
            totals.currency !== "USD" ||
            totals.contributionAmountCents !== 200 ||
            totals.payoutIntervalMonths !== 3
          ) {
            throw unavailable();
          }

          const ledger = {
            available: true,
            contributionCount:
              totals.contributionCount,
            uniqueMembers:
              totals.uniqueMemberCount,
            totalCents:
              totals.totalContributionsCents,
            total:
              totals.totalContributionsCents / 100,
            source:
              "clr_monthly_allocations",
          };

          growthPool = {
            available: true,
            id: 1,
            poolName: "Card Leo Growth Pool",
            ledgerSource: "clr",

            balance:
              totals.balanceCents / 100,

            balanceCents:
              totals.balanceCents,

            totalContributed:
              totals.totalContributionsCents / 100,

            totalMembersContributed:
              totals.uniqueMemberCount,

            contributionCount:
              totals.contributionCount,

            allocatedFounderSharesCents:
              totals.allocatedFounderSharesCents,

            settledFounderPayoutsCents:
              totals.settledFounderPayoutsCents,

            uncommittedCents:
              totals.uncommittedCents,

            sharedPoolCount: 1,
            payoutIntervalMonths: 3,
            ledger,

            reconciliation: {
              summaryBalance:
                totals.balanceCents / 100,

              ledgerBalance:
                ledger.total,

              summaryMemberCount:
                totals.uniqueMemberCount,

              ledgerMemberCount:
                totals.uniqueMemberCount,

              difference: null,
              matches: null,

              requiresReview:
                totals.reconciliation.requiresReview ||
                totals.balanceCents < 0 ||
                totals.uncommittedCents < 0,

              providerCashBalanceVerified:
                false,

              independentReads:
                true,
            },
          };
        } catch {
          // Canonical pool failure remains unavailable.
          // No legacy balance fallback is used.
        }
      }

      const balances = financial?.balances;

      const allowance = {
        available: Boolean(financial),
        ledgerSource: "clr",
        table: "clr_reward_awards",

        memberRecords: financial
          ? new Set(
              tables.clr_reward_awards.map(
                (award) => award.recipient_signup_id
              )
            ).size
          : null,

        pendingCents:
          balances?.held ?? null,

        pending:
          dollars(balances?.held),

        approvedCents: null,
        approved: null,

        availableCents:
          balances?.available ?? null,

        availableAmount:
          dollars(balances?.available),

        reservedCents:
          balances?.reserved ?? null,

        reserved:
          dollars(balances?.reserved),

        processingCents:
          balances?.processing ?? null,

        processing:
          dollars(balances?.processing),

        lifetimeLoadedCents: null,
        lifetimeLoaded: null,
        lifetimeSpentCents: null,
        lifetimeSpent: null,

        paidAwardCents:
          balances?.paid ?? null,

        paid:
          dollars(balances?.paid),

        settledPayoutCents:
          financial?.payouts.settledCents ?? null,

        liveCardBalanceVerified:
          false,

        requiresReview:
          financial?.requiresReview ?? true,
      };

      let founders;

      try {
        founders = buildCapacity(
          tables.clr_founder_reservations
        );
      } catch {
        founders = unknown({
          paidSeats: null,
          reservedSeats: null,
          availableSpots: null,
          states: [],
        });
      }

      founders.activeLifetimeFounders =
        activeFounders?.length ?? null;

      founders.purchasePriceCents = 100000;
      founders.monthlyChargeCents = 0;
      founders.enrollmentChargeCents = 0;

      const cardRows = tables.member_cards;

      const cardStatus = (row) =>
        lower(row.card_status || row.status);

      const cards = cardRows
        ? {
            available: true,
            total: cardRows.length,

            active: cardRows.filter(
              (row) =>
                ["active", "open"].includes(
                  cardStatus(row)
                ) &&
                row.card_paused !== true
            ).length,

            paused: cardRows.filter(
              (row) =>
                cardStatus(row) === "paused" ||
                row.card_paused === true
            ).length,

            closed: cardRows.filter(
              (row) =>
                [
                  "closed",
                  "terminated",
                  "cancelled",
                  "canceled",
                ].includes(cardStatus(row))
            ).length,

            totalAllowanceLoadedCents: null,
            totalAllowanceLoaded: null,
            providerStateVerified: false,
          }
        : unknown({
            total: null,
            active: null,
            paused: null,
            closed: null,
            totalAllowanceLoadedCents: null,
            totalAllowanceLoaded: null,
          });

      const access = {
        available: true,
        total: members.length,
        ready: 0,
        open: 0,
        suspended: 0,
        syncErrors: 0,
        pending: 0,
        basis: "stored_access_sync_flags",
        liveAccessVerificationPerformed: false,
      };

      for (const member of members) {
        const status = lower(
          member.access_member_status
        );

        const ready =
          member.access_perks_ready === true ||
          status === "open";

        if (ready) {
          access.ready += 1;
        }

        if (status === "open") {
          access.open += 1;
        }

        if (
          ["suspend", "suspended"].includes(status)
        ) {
          access.suspended += 1;
        }

        if (text(member.access_sync_error)) {
          access.syncErrors += 1;
        }

        if (
          !ready &&
          !["suspend", "suspended"].includes(status)
        ) {
          access.pending += 1;
        }
      }

      const links = tables.clr_referral_links;

      const byRecruit = links
        ? new Map(
            links.map((link) => [
              link.recruited_signup_id,
              link.referrer_signup_id,
            ])
          )
        : null;

      const teamCount = links
        ? links.filter(
            (link) =>
              byRecruit.has(
                link.referrer_signup_id
              )
          ).length
        : null;

      const referrals = {
        available: Boolean(links),

        total:
          links?.length ?? null,

        direct:
          links?.length ?? null,

        team:
          teamCount,

        directReferrals:
          links?.length ?? null,

        teamReferrals:
          teamCount,

        pending:
          financial?.heldReferralCount ?? null,

        pendingReferrals:
          null,

        pendingRewards:
          financial?.heldReferralCount ?? null,

        rewarded:
          null,

        estimatedRewardAmount:
          dollars(financial?.referralEarnedCents),

        recordedRewardCents:
          financial?.referralEarnedCents ?? null,

        rewardBasis:
          "recorded_nonreversed_direct_and_second_level_awards_including_held",

        estimatesFromSignupCounts:
          false,

        teamDeletionPerformed:
          false,
      };

      const supportRows = tables.support_tickets;

      const support = supportRows
        ? {
            available: true,
            total: supportRows.length,

            open: supportRows.filter(
              (row) =>
                OPEN_SUPPORT.has(
                  lower(row.status)
                )
            ).length,

            urgent: supportRows.filter(
              (row) =>
                lower(row.priority) === "urgent"
            ).length,

            tickets: [...supportRows]
              .sort(
                (a, b) =>
                  String(b.updated_at).localeCompare(
                    String(a.updated_at)
                  )
              )
              .slice(0, 8)
              .map((row) => ({
                id: row.id,
                ticketNumber: text(row.ticket_number),
                subject: text(row.subject),
                status: text(row.status),
                statusLabel: title(row.status || "open"),
                priority: text(row.priority),
                priorityLabel: title(row.priority || "normal"),

                memberId:
                  text(row.member_id || row.signup_id),

                createdAt:
                  iso(row.created_at),

                updatedAt:
                  iso(row.updated_at),

                lastMessageAt:
                  iso(row.last_message_at),
              })),
          }
        : unknown({
            total: null,
            open: null,
            urgent: null,
            tickets: [],
          });

      let activity = unknown({
        items: [],
      });

      try {
        const response = await bounded(
          client
            .from("member_activity")
            .select("*")
            .order("created_at", {
              ascending: false,
            })
            .limit(12)
            .abortSignal(
              AbortSignal.timeout(timeoutMs)
            )
        );

        if (
          response.error ||
          !Array.isArray(response.data)
        ) {
          throw unavailable();
        }

        activity = {
          available: true,

          items: response.data.map((row) => ({
            id: row.id,

            memberId:
              text(row.member_id || row.signup_id),

            type:
              text(row.activity_type || row.type) ||
              "activity",

            title:
              text(row.title) ||
              title(
                row.activity_type ||
                row.type ||
                "activity"
              ),

            description: null,

            status:
              text(row.status),

            createdAt:
              iso(row.created_at),

            occurredAt:
              iso(row.occurred_at || row.created_at),
          })),
        };
      } catch {
        // Optional activity does not invent
        // an empty verified history.
      }

      const health = {};

      const availability = {
        database: true,
        members: membershipVerified,
        growthPool: growthPool.available,
        cards: cards.available,
        allowance: allowance.available,
        referrals: referrals.available,
        support: support.available,
        founders: founders.available,
        payments: Boolean(paymentSummary),
        payouts: Boolean(financial),
        activity: activity.available,
      };

      for (
        const [name, available] of
        Object.entries(availability)
      ) {
        const needsReview =
          name === "growthPool"
            ? growthPool.reconciliation?.requiresReview
            : name === "payments"
              ? paymentSummary?.requiresReview
              : ["allowance", "payouts"].includes(name) &&
                financial?.requiresReview;

        health[name] = {
          status:
            !available
              ? "unavailable"
              : needsReview
                ? "reconciliation_required"
                : "available",

          healthy:
            available && !needsReview,

          providerVerified:
            false,
        };
      }

      health.growthPool.summaryMatchesLedger = null;

      const partial = Object.values(health).some(
        (module) => module.healthy !== true
      );

      const summary = {
        totalMembers: members.length,
        activePaidMembers: memberSummary.activePaid,

        activeRegularMembers:
          regularActive?.length ?? null,

        activeLifetimeFounders:
          activeFounders?.length ?? null,

        pendingPayments:
          pending,

        monthlyMembershipRevenue:
          dollars(monthlyCents),

        growthPoolBalance:
          growthPool.balance,

        growthPoolMembers:
          growthPool.totalMembersContributed,

        allowanceOutstanding:
          allowance.availableAmount,

        cardsIssued:
          cards.active,

        accessPerksReady:
          access.ready,

        directReferrals:
          referrals.direct,

        teamReferrals:
          referrals.team,

        pendingReferralRewards:
          referrals.pending,

        estimatedReferralRewards:
          referrals.estimatedRewardAmount,

        openSupportTickets:
          support.open,

        urgentSupportTickets:
          support.urgent,

        recordedCollectedRevenueCents:
          paymentSummary?.collectedCents ?? null,

        referralBonusEarnedCents:
          financial?.bonusEarnedCents ?? null,

        founderPoolEarnedCents:
          financial?.founderPoolEarnedCents ?? null,
      };

      const safeAdmin = {
        id: admin.id,
        email: text(admin.email),
        fullName: text(admin.email),

        role:
          admin.isSuperAdmin
            ? "super_admin"
            : "admin",

        isSuperAdmin:
          admin.isSuperAdmin === true,

        ...admin.permissions,

        canManageCards:
          admin.permissions.canManageMembers === true,

        canManageGrowthPool:
          admin.permissions.canManageRewards === true &&
          admin.permissions.canViewAuditLogs === true,

        canManageAccessPerks:
          admin.permissions.canManageMembers === true,
      };

      const todayKey = (date) =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/New_York",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(date);

      const today = todayKey(
        new Date(timestamp)
      );

      const data = {
        authenticated: true,

        admin:
          safeAdmin,

        summary,

        members:
          memberSummary,

        revenue: {
          estimatedMonthlyMembership:
            dollars(monthlyCents),

          estimatedMonthlyMembershipCents:
            monthlyCents,

          activePaidMembers:
            regularActive?.length ?? null,

          defaultMonthlyFee:
            20,

          recordedCollectedCents:
            paymentSummary?.collectedCents ?? null,

          recordedRefundedCents:
            paymentSummary?.refundedCents ?? null,

          source:
            "active_regular_member_estimate_excluding_lifetime_founders",

          note:
            "Estimate only. Excludes founders and enrollment fees; does not prove Stripe collection or bank settlement.",
        },

        signups: {
          total: members.length,

          today: members.filter(
            (member) =>
              iso(member.created_at) &&
              todayKey(
                new Date(member.created_at)
              ) === today
          ).length,

          timeZone:
            "America/New_York",

          recent:
            recentSignups,
        },

        recentSignups,

        growthPool,

        allowance,

        rewards: {
          ...allowance,

          available:
            allowance.availableAmount,

          dataAvailable:
            allowance.available,

          bonusEarnedCents:
            financial?.bonusEarnedCents ?? null,

          founderPoolEarnedCents:
            financial?.founderPoolEarnedCents ?? null,
        },

        cards,

        access,

        accessPerks:
          access,

        referrals,

        support,

        activity,

        founders,

        payments:
          paymentSummary ||
          unknown({
            collectedCents: null,
            refundedCents: null,
            recordedNetCents: null,
          }),

        payouts:
          financial?.payouts ||
          unknown({
            counts: null,
            amountsCents: null,
            settledCents: null,
          }),

        health,

        financialConfiguration: config
          ? {
              financialProcessingEnabled:
                config.financial_processing_enabled,

              payoutsEnabled:
                config.payouts_enabled,

              expectedStripeLivemode:
                config.expected_stripe_livemode,

              poolPayoutIntervalMonths:
                3,

              approvedAt:
                iso(config.approved_at),
            }
          : null,

        partial,

        requiresReview:
          partial,

        independentReads:
          true,

        providerCashBalanceVerified:
          false,

        healthScope:
          "database_read_availability_not_production_readiness",

        ledgerSource:
          "clr",

        moduleStatus,

        links: {
          dashboard: "/admin/index.html",
          signups: "/admin/signups.html",
          members: "/admin/members.html",
          referrals: "/admin/referrals.html",
          rewards: "/admin/rewards.html",
          cards: "/admin/cards.html",
          growthPool: "/admin/growth-pool.html",
          accessPerks: "/admin/access-perks.html",
          activity: "/admin/activity.html",
          support: "/admin/support.html",
          founders: "/admin/founders.html",
          payouts: "/admin/payouts.html",
          reports: "/admin/reports.html",
        },

        fetchedAt:
          new Date(timestamp).toISOString(),
      };

      try {
        await bounded(
          audit(req, {
            action: "admin_overview_read",
            adminId: admin.id,
            partial,
          })
        );
      } catch {
        // Read-only reporting remains read-only.
      }

      return reply(200, {
        success: true,
        ok: true,

        message:
          partial
            ? "Admin overview loaded with sections requiring review."
            : "Admin overview loaded successfully.",

        data,
      });
    } catch (error) {
      const safe =
        error instanceof AdminAuthError ||
        error instanceof OverviewError
          ? error
          : unavailable();

      if (safe.status === 401) {
        res.setHeader(
          "WWW-Authenticate",
          "Bearer"
        );
      }

      return reply(
        safe.status,
        {
          success: false,
          ok: false,
          code: safe.code,
          message: safe.message,
        }
      );
    }
  };
}

export default createAdminOverviewHandler();