/**
 * File 49 — Card Leo Rewards admin member directory (read-only).
 *
 * GET /api/admin/members
 *
 * File 4 administrator bearer authentication is required.
 *
 * Preserves:
 * search/status/payment/access/tier/role/sort/page/limit filters.
 *
 * Adds:
 * membershipType=all|regular|founder
 * state=all|FL (50 states)
 *
 * Page size: 1..250.
 * Global summaries are calculated before filtering.
 *
 * Founder payment proof and access come from File 5,
 * not stored unpaid flags.
 *
 * CLR awards, payout items and monthly allocations provide money figures.
 *
 * No billing, activation, suspension, reparenting, deletion
 * or payout occurs here.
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

const OPTIONS = {
  status: [
    "all",
    "pending",
    "active",
    "approved",
    "paid",
    "paused",
    "suspended",
    "cancelled",
    "canceled",
    "closed",
    "revoked",
    "review_required",
  ],

  payment: [
    "all",
    "paid",
    "pending",
    "unpaid",
    "payment_pending",
    "past_due",
    "failed",
    "review_required",
  ],

  access: [
    "all",
    "ready",
    "pending",
    "suspended",
    "error",
  ],

  tier: [
    "all",
    "core",
    "silver",
    "gold",
    "platinum",
    "vip",
  ],

  role: [
    "all",
    "member",
    "admin",
    "support",
  ],

  sort: [
    "newest",
    "oldest",
    "name",
    "status",
    "payment",
    "access",
    "rewards",
    "referrals",
  ],

  membershipType: [
    "all",
    "regular",
    "founder",
  ],
};

const AWARD_STATUSES = [
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
];

const PAID = [
  "paid",
  "active",
  "current",
  "complete",
  "completed",
  "succeeded",
];

const BLOCKED = [
  "suspended",
  "suspend",
  "paused",
  "disabled",
  "denied",
  "cancelled",
  "canceled",
  "closed",
  "blocked",
  "banned",
];

const OPEN_SUPPORT = [
  "open",
  "new",
  "pending",
  "in_progress",
  "waiting",
  "waiting_on_member",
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

class DirectoryError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new DirectoryError(
    503,
    "ADMIN_MEMBERS_UNAVAILABLE",
    "The member directory could not verify its records. Please try again later."
  );

const badRequest = () =>
  new DirectoryError(
    400,
    "INVALID_MEMBER_FILTER",
    "Use valid member-directory filters and a page size between 1 and 250."
  );

function cents(value) {
  if (
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw unavailable();
  }

  return Number(value);
}

function add(a, b) {
  const total = a + b;

  if (!Number.isSafeInteger(total)) {
    throw unavailable();
  }

  return total;
}

function filtersFor(query = {}) {
  if (
    !query ||
    typeof query !== "object" ||
    Array.isArray(query) ||
    Object.keys(query).some(
      (key) =>
        ![
          ...Object.keys(OPTIONS),
          "search",
          "page",
          "limit",
          "state",
        ].includes(key)
    ) ||
    Object.values(query).some(
      (value) => typeof value !== "string"
    )
  ) {
    throw badRequest();
  }

  const filters = {};

  for (
    const [key, values] of Object.entries(OPTIONS)
  ) {
    const value =
      lower(query[key]) ||
      (key === "sort" ? "newest" : "all");

    if (!values.includes(value)) {
      throw badRequest();
    }

    filters[key] = value;
  }

  filters.search = lower(query.search);

  if (filters.search.length > 200) {
    throw badRequest();
  }

  filters.state =
    text(query.state).toUpperCase() || "ALL";

  if (
    filters.state !== "ALL" &&
    !US_STATE_CODES.includes(filters.state)
  ) {
    throw badRequest();
  }

  for (
    const [key, fallback, max] of [
      ["page", 1, 1000000],
      ["limit", 50, 250],
    ]
  ) {
    const value =
      query[key] === undefined
        ? fallback
        : Number(query[key]);

    if (
      (
        query[key] !== undefined &&
        !/^\d+$/.test(query[key])
      ) ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > max
    ) {
      throw badRequest();
    }

    filters[key] = value;
  }

  return filters;
}

function group(rows, keyFor) {
  if (!rows) return null;

  const result = new Map();

  for (const row of rows) {
    const key = keyFor(row);

    if (!key) continue;

    if (!result.has(key)) {
      result.set(key, []);
    }

    result.get(key).push(row);
  }

  return result;
}

function unique(rows, keyFor) {
  const groups = group(rows, keyFor);

  if (!groups) return null;

  return new Map(
    [...groups].map(([key, values]) => [
      key,
      values.length === 1
        ? values[0]
        : null,
    ])
  );
}

/**
 * Read-only lookup adapter for the existing File 5 entitlement service.
 * Uses fetched records and exposes no database mutation methods.
 */
function entitlementSnapshot(tables) {
  const indexes = new Map();

  return {
    from(table) {
      if (!Array.isArray(tables[table])) {
        throw unavailable();
      }

      let matches = null;

      const query = {
        select() {
          return query;
        },

        eq(key, value) {
          const name = `${table}:${key}`;

          if (!indexes.has(name)) {
            indexes.set(
              name,
              group(
                tables[table],
                (row) => row[key]
              )
            );
          }

          const candidates =
            indexes.get(name).get(value) || [];

          matches =
            matches === null
              ? candidates
              : matches.filter(
                  (row) => row[key] === value
                );

          return query;
        },

        maybeSingle() {
          return query;
        },

        abortSignal() {
          return query;
        },

        then(resolve, reject) {
          const rows = matches || [];

          return Promise.resolve(
            rows.length > 1
              ? {
                  error: {
                    code: "DUPLICATE",
                  },
                }
              : {
                  data: rows[0] || null,
                }
          ).then(resolve, reject);
        },
      };

      return query;
    },
  };
}

function buildLedger(tables, config) {
  if (
    !config ||
    typeof config.expected_stripe_livemode !== "boolean" ||
    !tables.clr_payments ||
    !tables.clr_reward_awards ||
    !tables.clr_payout_items
  ) {
    throw unavailable();
  }

  const memberIds = new Set(
    tables.signups.map((row) => row.id)
  );

  const payments = new Map();

  for (const payment of tables.clr_payments) {
    if (
      !memberIds.has(payment.signup_id) ||
      payment.currency !== "usd" ||
      payment.livemode !== config.expected_stripe_livemode ||
      cents(payment.refunded_cents) >
        cents(payment.collected_cents) ||
      cents(payment.collected_cents) >
        cents(payment.expected_cents)
    ) {
      throw unavailable();
    }

    if (
      ![
        "enrollment",
        "monthly",
        "arrears",
        "founder",
      ].includes(payment.payment_kind) ||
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

    const expected = cents(
      payment.expected_cents
    );

    if (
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
        (
          expected < 2000 ||
          expected % 2000 !== 0
        )
      ) ||
      (
        payment.status === "paid" &&
        (
          cents(payment.collected_cents) !== expected ||
          cents(payment.refunded_cents) !== 0 ||
          !iso(payment.paid_at)
        )
      )
    ) {
      throw unavailable();
    }

    payments.set(payment.id, payment);
  }

  const paymentReviewRequired =
    tables.clr_payments.some(
      (payment) =>
        [
          "refunded",
          "partially_refunded",
          "disputed",
        ].includes(payment.status)
    );

  const byMember = new Map(
    tables.signups.map((row) => [
      row.id,
      {
        balances: Object.fromEntries(
          AWARD_STATUSES.map(
            (status) => [status, 0]
          )
        ),

        earned: 0,
        referralEarned: 0,
        bonusEarned: 0,
        founderPoolEarned: 0,
        heldReferralCount: 0,
        settled: 0,

        requiresReview:
          paymentReviewRequired,
      },
    ])
  );

  const awards = new Map();

  for (const award of tables.clr_reward_awards) {
    const member = byMember.get(
      award.recipient_signup_id
    );

    const amount = cents(
      award.amount_cents
    );

    if (
      !member ||
      !AWARD_STATUSES.includes(award.status) ||
      award.currency !== "usd" ||
      amount < 1 ||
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

    awards.set(award.id, award);

    member.balances[award.status] = add(
      member.balances[award.status],
      amount
    );

    if (award.status !== "reversed") {
      member.earned = add(
        member.earned,
        amount
      );

      if (
        ["direct", "second_level"].includes(
          award.award_kind
        )
      ) {
        member.referralEarned = add(
          member.referralEarned,
          amount
        );

        if (award.status === "held") {
          member.heldReferralCount += 1;
        }
      }

      if (award.award_kind === "bonus") {
        member.bonusEarned = add(
          member.bonusEarned,
          amount
        );
      }

      if (
        award.award_kind === "founder_pool"
      ) {
        member.founderPoolEarned = add(
          member.founderPoolEarned,
          amount
        );
      }
    }
  }

  const seenAwards = new Set();
  const settledAwards = new Set();

  for (const item of tables.clr_payout_items) {
    const award = awards.get(
      item.award_id
    );

    if (
      !award ||
      seenAwards.has(item.award_id) ||
      item.recipient_signup_id !==
        award.recipient_signup_id ||
      cents(item.amount_cents) !==
        cents(award.amount_cents) ||
      ![
        "queued",
        "processing",
        "settled",
        "failed",
        "unknown",
      ].includes(item.status)
    ) {
      throw unavailable();
    }

    seenAwards.add(item.award_id);

    const member = byMember.get(
      item.recipient_signup_id
    );

    if (
      ["unknown", "failed"].includes(item.status)
    ) {
      member.requiresReview = true;
    }

    if (item.status === "settled") {
      settledAwards.add(award.id);

      member.settled = add(
        member.settled,
        cents(item.amount_cents)
      );

      if (
        !iso(item.settled_at) ||
        award.status !== "paid"
      ) {
        member.requiresReview = true;
      }
    }
  }

  for (const award of awards.values()) {
    if (
      award.status === "paid" &&
      !settledAwards.has(award.id)
    ) {
      byMember.get(
        award.recipient_signup_id
      ).requiresReview = true;
    }
  }

  return {
    byMember,
    payments,
  };
}

function buildPool(tables, ledger) {
  if (
    !tables.clr_monthly_allocations ||
    !ledger
  ) {
    return null;
  }

  const result = new Map(
    tables.signups.map((row) => [
      row.id,
      {
        cents: 0,
        count: 0,
        requiresReview: false,
      },
    ])
  );

  const periods = new Set();
  const unitsByPayment = new Map();

  for (
    const allocation of
    tables.clr_monthly_allocations
  ) {
    const payment = ledger.payments.get(
      allocation.payment_id
    );

    const member = result.get(
      allocation.signup_id
    );

    const key =
      `${allocation.signup_id}:${allocation.billing_period_start}`;

    if (
      !payment ||
      !member ||
      payment.signup_id !== allocation.signup_id ||
      !["monthly", "arrears"].includes(payment.payment_kind) ||
      cents(allocation.amount_cents) !== 2000 ||
      cents(allocation.pool_cents) !== 200 ||
      periods.has(key) ||
      !/^\d{4}-\d{2}-10$/.test(
        text(allocation.billing_period_start)
      ) ||
      !iso(
        `${allocation.billing_period_start}T00:00:00Z`
      ) ||
      new Date(
        `${allocation.billing_period_start}T00:00:00Z`
      ).toISOString().slice(0, 10) !==
        allocation.billing_period_start
    ) {
      throw unavailable();
    }

    periods.add(key);

    unitsByPayment.set(
      payment.id,
      (unitsByPayment.get(payment.id) || 0) + 1
    );

    if (
      payment.status === "paid" &&
      cents(payment.refunded_cents) === 0
    ) {
      member.cents = add(
        member.cents,
        200
      );

      member.count += 1;
    } else {
      member.requiresReview = true;
    }
  }

  for (
    const payment of ledger.payments.values()
  ) {
    if (
      payment.status === "paid" &&
      ["monthly", "arrears"].includes(payment.payment_kind) &&
      (unitsByPayment.get(payment.id) || 0) * 2000 !==
        cents(payment.collected_cents)
    ) {
      throw unavailable();
    }
  }

  return result;
}

function safePortalUrl(value) {
  const path = text(value);

  return /^\/portal\/[A-Za-z0-9/_-]+\.html$/.test(path)
    ? path
    : "/portal/index.html";
}

function applyFilters(members, f) {
  return members.filter((member) => {
    const matchesStatus =
      f.status === "all" ||
      (
        f.status === "active"
          ? member.active === true
          : f.status === "paid"
            ? member.paid === true
            : f.status === "pending"
              ? member.paymentRequired === true
              : f.status === "suspended"
                ? member.suspended
                : member.status === f.status
      );

    const matchesPayment =
      f.payment === "all" ||
      (
        f.payment === "paid"
          ? member.paid === true
          : f.payment === "pending"
            ? member.paymentRequired === true
            : member.paymentStatus === f.payment
      );

    const search = [
      member.id,
      member.profileId,
      member.fullName,
      member.email,
      member.phone,
      member.city,
      member.state,
      member.status,
      member.paymentStatus,
      member.accessMemberStatus,
      member.accessMemberIdentifier,
      member.referralCode,
      member.stripeCustomerId,
      member.stripeSubscriptionId,
      member.cardLastFour,
      member.membershipType,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return (
      matchesStatus &&
      matchesPayment &&
      (!f.search || search.includes(f.search)) &&
      (
        f.access === "all" ||
        member.access.status === f.access
      ) &&
      (
        f.tier === "all" ||
        lower(member.tier) === f.tier
      ) &&
      (
        f.role === "all" ||
        lower(member.role) === f.role
      ) &&
      (
        f.membershipType === "all" ||
        member.membershipType === f.membershipType
      ) &&
      (
        f.state === "ALL" ||
        member.state === f.state
      )
    );
  });
}

function sortMembers(members, sort) {
  const numberSort = (key) => (a, b) =>
    a[key] == null
      ? (
          b[key] == null
            ? a.id.localeCompare(b.id)
            : 1
        )
      : b[key] == null
        ? -1
        : b[key] - a[key] ||
          a.id.localeCompare(b.id);

  const sorters = {
    newest: (a, b) =>
      String(b.createdAt || "").localeCompare(
        String(a.createdAt || "")
      ) || a.id.localeCompare(b.id),

    oldest: (a, b) =>
      String(a.createdAt || "").localeCompare(
        String(b.createdAt || "")
      ) || a.id.localeCompare(b.id),

    name: (a, b) =>
      lower(a.fullName).localeCompare(
        lower(b.fullName)
      ) || a.id.localeCompare(b.id),

    status: (a, b) =>
      a.status.localeCompare(b.status) ||
      a.id.localeCompare(b.id),

    payment: (a, b) =>
      a.paymentStatus.localeCompare(
        b.paymentStatus
      ) || a.id.localeCompare(b.id),

    access: (a, b) =>
      a.access.status.localeCompare(
        b.access.status
      ) || a.id.localeCompare(b.id),

    rewards:
      numberSort("totalEarned"),

    referrals:
      numberSort("totalReferrals"),
  };

  return [...members].sort(
    sorters[sort]
  );
}

function alias(row, mapping) {
  for (
    const [destination, source] of
    Object.entries(mapping)
  ) {
    row[destination] = row[source];
  }

  return row;
}

function buildSummary(members) {
  const count = (predicate) =>
    members.filter(predicate).length;

  const knownCount = (
    field,
    predicate = (value) => value === true
  ) =>
    members.some(
      (member) => member[field] == null
    )
      ? null
      : count(
          (member) => predicate(member[field])
        );

  const totalMoney = (getValue) => {
    const values = members.map(
      getValue
    );

    return values.some(
      (value) => value == null
    )
      ? null
      : dollars(
          values.reduce(
            (total, value) =>
              add(total, value),
            0
          )
        );
  };

  const summary = {
    total:
      members.length,

    activeMembers:
      knownCount("active"),

    activePaid:
      knownCount("activePaid"),

    activeRegularMembers:
      members.some(
        (member) => member.active == null
      )
        ? null
        : count(
            (member) =>
              member.active &&
              member.membershipType === "regular"
          ),

    activeLifetimeFounders:
      members.some(
        (member) => member.active == null
      )
        ? null
        : count(
            (member) =>
              member.active &&
              member.isLifetimeFounder === true
          ),

    pendingPayment:
      knownCount("paymentRequired"),

    suspended:
      count((member) => member.suspended),

    accessReady:
      count((member) => member.access.ready),

    accessPending:
      count(
        (member) =>
          member.access.status === "pending"
      ),

    accessErrors:
      count(
        (member) =>
          Boolean(member.access.syncError)
      ),

    cardsConfigured:
      knownCount("hasCard"),

    growthPoolContributed:
      members.some(
        (member) => !member.growthPool.available
      )
        ? null
        : count(
            (member) =>
              member.growthPool.contributed
          ),

    directReferrals:
      members.some(
        (member) => member.directReferrals == null
      )
        ? null
        : members.reduce(
            (total, member) =>
              total + member.directReferrals,
            0
          ),

    teamReferrals:
      members.some(
        (member) => member.teamReferrals == null
      )
        ? null
        : members.reduce(
            (total, member) =>
              total + member.teamReferrals,
            0
          ),

    pendingReferrals:
      null,

    estimatedReferralRewards:
      totalMoney(
        (member) => member.referrals.earnedCents
      ),

    allowanceAvailable:
      totalMoney(
        (member) => member.allowance.availableCents
      ),

    allowanceApproved:
      null,

    lifetimeAllowanceLoaded:
      null,

    openSupportTickets:
      members.some(
        (member) => member.openSupportTickets == null
      )
        ? null
        : members.reduce(
            (total, member) =>
              total + member.openSupportTickets,
            0
          ),

    monthlyMembershipRevenue:
      members.some(
        (member) => member.active == null
      )
        ? null
        : count(
            (member) =>
              member.active &&
              member.membershipType === "regular"
          ) * 20,

    statusCounts: {
      pending:
        knownCount("paymentRequired"),

      active:
        knownCount("active"),

      paid:
        knownCount("paid"),

      suspended:
        count((member) => member.suspended),

      closed:
        count(
          (member) =>
            member.status === "closed"
        ),
    },

    monthlyRevenueBasis:
      "active_regular_member_estimate_excluding_founders",

    providerVerificationPerformed:
      false,
  };

  return alias(summary, {
    totalMembers: "total",
    total_members: "total",
    activePaidMembers: "activePaid",
    active_paid_members: "activePaid",
    pendingPayments: "pendingPayment",
    pending_payments: "pendingPayment",
    accessPerksReady: "accessReady",
    access_perks_ready: "accessReady",
    cardsIssued: "cardsConfigured",
    cards_issued: "cardsConfigured",
    growthPoolMembers: "growthPoolContributed",
    growth_pool_members: "growthPoolContributed",
  });
}

export function createAdminMembersHandler({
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
      "Invalid directory limits."
    );
  }

  return async function handler(req, res) {
    const headers = {
      "Content-Type":
        "application/json; charset=utf-8",

      "Cache-Control":
        "private, no-store, no-cache, must-revalidate",

      "CDN-Cache-Control":
        "no-store",

      "Vercel-CDN-Cache-Control":
        "no-store",

      Vary:
        "Authorization",

      "X-Robots-Tag":
        "noindex, nofollow",
    };

    for (
      const [key, value] of Object.entries(headers)
    ) {
      res.setHeader(key, value);
    }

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

    const deadline =
      Date.now() + runBudgetMs;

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
        throw new DirectoryError(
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
        throw new DirectoryError(
          403,
          "ADMIN_PERMISSION_REQUIRED",
          "Member management, rewards management and audit access are required."
        );
      }

      const filters = filtersFor(
        req.query
      );

      if (
        req.body != null &&
        (
          typeof req.body !== "object" ||
          Array.isArray(req.body) ||
          Object.keys(req.body).length
        )
      ) {
        throw badRequest();
      }

      const timestamp = now();

      if (!Number.isFinite(timestamp)) {
        throw unavailable();
      }

      const client = await bounded(
        getClient()
      );

      async function scan(
        table,
        key = "id"
      ) {
        const rows = [];
        const seen = new Set();

        let cursor = null;

        for (;;) {
          let query = client
            .from(table)
            .select("*")
            .order(key, {
              ascending: true,
            })
            .limit(500);

          if (cursor) {
            query = query.gt(
              key,
              cursor
            );
          }

          const result = await bounded(
            query.abortSignal(
              AbortSignal.timeout(timeoutMs)
            )
          );

          if (
            result.error ||
            !Array.isArray(result.data) ||
            result.data.length > 500
          ) {
            throw unavailable();
          }

          for (const row of result.data) {
            if (
              !UUID.test(text(row[key])) ||
              seen.has(row[key])
            ) {
              throw unavailable();
            }

            seen.add(row[key]);
            rows.push(row);
          }

          if (
            rows.length > maximumRows
          ) {
            throw unavailable();
          }

          if (
            result.data.length < 500
          ) {
            return rows;
          }

          cursor =
            result.data.at(-1)[key];
        }
      }

      const definitions = [
        ["signups", "id"],
        ["clr_founder_memberships", "signup_id"],
        ["clr_founder_reservations", "id"],
        ["clr_payments", "id"],
        ["clr_reward_awards", "id"],
        ["clr_payout_items", "id"],
        ["clr_monthly_allocations", "id"],
        ["clr_referral_links", "recruited_signup_id"],
        ["profiles", "id"],
        ["admin_roles", "profile_id"],
        ["member_onboarding", "profile_id"],
        ["reward_accounts", "profile_id"],
        ["member_cards", "id"],
        ["support_tickets", "id"],
        ["admin_notes", "id"],
      ];

      const results = await Promise.allSettled(
        definitions.map(([table, key]) =>
          table === "support_tickets" &&
          admin.permissions.canManageSupport !== true
            ? Promise.reject(unavailable())
            : scan(table, key)
        )
      );

      const tables = {};
      const systems = {};

      definitions.forEach(([table], index) => {
        tables[table] =
          results[index].status === "fulfilled"
            ? results[index].value
            : null;

        systems[table] =
          tables[table] !== null;
      });

      if (!tables.signups) {
        throw unavailable();
      }

      let config = null;

      try {
        const result = await bounded(
          client
            .from("clr_program_configuration")
            .select("expected_stripe_livemode")
            .eq("id", 1)
            .maybeSingle()
            .abortSignal(
              AbortSignal.timeout(timeoutMs)
            )
        );

        if (result.error) {
          throw unavailable();
        }

        config = result.data;
      } catch {
        // Financial data stays unknown
        // without mode configuration.
      }

      let ledger = null;
      let pools = null;

      try {
        ledger = buildLedger(
          tables,
          config
        );
      } catch {
        // Never fall back to legacy earnings.
      }

      try {
        pools = buildPool(
          tables,
          ledger
        );
      } catch {
        pools = null;
      }

      const contexts = new Map();

      if (
        tables.clr_founder_memberships &&
        tables.clr_founder_reservations &&
        tables.clr_payments
      ) {
        const snapshot =
          entitlementSnapshot(tables);

        const service =
          createMemberEntitlements({
            getClient: async () => snapshot,
            now: () => timestamp,
            timeoutMs,
          });

        for (
          let offset = 0;
          offset < tables.signups.length;
          offset += 100
        ) {
          await Promise.all(
            tables.signups
              .slice(offset, offset + 100)
              .map(async (row) => {
                try {
                  const context = await bounded(
                    service.getMemberEntitlements(
                      row.id
                    )
                  );

                  if (
                    context?.member?.id !== row.id
                  ) {
                    throw unavailable();
                  }

                  contexts.set(
                    row.id,
                    context
                  );
                } catch {
                  // An unverifiable membership is not
                  // regular, active or billable by default.
                }
              })
          );

          if (Date.now() >= deadline) {
            throw unavailable();
          }
        }
      }

      const profilesById = unique(
        tables.profiles,
        (row) => row.id
      );

      const profilesBySignup = unique(
        tables.profiles,
        (row) => row.signup_id
      );

      const roles = unique(
        tables.admin_roles,
        (row) => row.profile_id
      );

      const onboarding = unique(
        tables.member_onboarding,
        (row) => row.profile_id
      );

      const rewardAccounts = unique(
        tables.reward_accounts,
        (row) => row.profile_id
      );

      const cards = group(
        tables.member_cards,
        (row) => row.member_id || row.signup_id
      );

      const notes = group(
        tables.admin_notes,
        (row) => row.target_profile_id || row.profile_id
      );

      const founders = unique(
        tables.clr_founder_memberships,
        (row) => row.signup_id
      );

      let links =
        tables.clr_referral_links;

      const direct = new Map();
      const team = new Map();

      if (links) {
        const parents = new Map();

        const ids = new Set(
          tables.signups.map(
            (row) => row.id
          )
        );

        for (const link of links) {
          if (
            !ids.has(link.recruited_signup_id) ||
            !ids.has(link.referrer_signup_id) ||
            link.recruited_signup_id ===
              link.referrer_signup_id
          ) {
            links = null;
            break;
          }

          parents.set(
            link.recruited_signup_id,
            link.referrer_signup_id
          );
        }

        if (links) {
          for (const link of links) {
            direct.set(
              link.referrer_signup_id,
              (
                direct.get(
                  link.referrer_signup_id
                ) || 0
              ) + 1
            );

            const ancestor = parents.get(
              link.referrer_signup_id
            );

            if (ancestor) {
              team.set(
                ancestor,
                (team.get(ancestor) || 0) + 1
              );
            }
          }
        }
      }

      const allMembers =
        tables.signups.map((signup) => {
          const e =
            contexts.get(signup.id)?.entitlements;

          const founderRecord =
            founders?.get(signup.id);

          const membershipType =
            e?.membershipType ||
            (
              founders?.has(signup.id)
                ? "founder"
                : "unknown"
            );

          const lifetime =
            e?.isLifetimeFounder ?? null;

          const active =
            e?.canUseBenefits ?? null;

          const founderVerified =
            lifetime === true;

          const status = e
            ? active
              ? "active"
              : membershipType === "founder"
                ? BLOCKED.includes(lower(signup.status))
                  ? lower(signup.status)
                  : ["suspended", "revoked"].includes(
                      founderRecord?.status
                    )
                    ? founderRecord.status
                    : "review_required"
                : lower(
                    signup.membership_status ||
                    signup.status
                  ) || "pending"
            : "review_required";

          const paymentStatus =
            membershipType === "founder"
              ? founderVerified
                ? "paid"
                : "review_required"
              : e
                ? lower(signup.payment_status) || "pending"
                : "review_required";

          const linked =
            profilesById?.get(
              signup.portal_user_id
            ) ||
            profilesBySignup?.get(signup.id) ||
            null;

          const profile =
            linked &&
            (
              !linked.signup_id ||
              linked.signup_id === signup.id
            ) &&
            (
              !signup.portal_user_id ||
              linked.id === signup.portal_user_id
            )
              ? linked
              : null;

          const adminRole =
            signup.portal_user_id
              ? roles?.get(signup.portal_user_id)
              : null;

          const isOperator = adminRole
            ? (
                adminRole.is_super_admin === true ||
                Object.entries(adminRole).some(
                  ([key, value]) =>
                    key.startsWith("can_manage_") &&
                    value === true
                ) ||
                adminRole.can_view_audit_logs === true
              )
            : false;

          const supportOnly =
            adminRole?.can_manage_support === true &&
            adminRole?.is_super_admin !== true &&
            !Object.entries(adminRole).some(
              ([key, value]) =>
                key !== "can_manage_support" &&
                key.startsWith("can_") &&
                value === true
            );

          const role =
            roles === null
              ? "unknown"
              : isOperator
                ? supportOnly
                  ? "support"
                  : "admin"
                : "member";

          const tier =
            text(signup.tier || profile?.tier) ||
            "core";

          const storedReady =
            signup.access_perks_ready === true ||
            lower(signup.access_member_status) === "open";

          const accessError =
            text(signup.access_sync_error);

          const accessStatus =
            accessError
              ? "error"
              : ["suspend", "suspended"].includes(
                  lower(signup.access_member_status)
                )
                ? "suspended"
                : storedReady
                  ? "ready"
                  : "pending";

          const access = {
            ready:
              storedReady,

            status:
              accessStatus,

            memberStatus:
              text(signup.access_member_status) ||
              "pending",

            memberIdentifier:
              text(signup.access_member_identifier) ||
              null,

            syncError:
              accessError || null,

            syncedAt:
              iso(signup.access_synced_at),

            suspendedAt:
              iso(signup.access_suspended_at),

            membershipEligible:
              active,

            liveProviderVerified:
              false,

            basis:
              "stored_access_sync_flags",
          };

          const memberCards =
            cards?.get(signup.id) || [];

          const selectedCard =
            [...memberCards].sort(
              (a, b) =>
                String(b.created_at).localeCompare(
                  String(a.created_at)
                ) ||
                a.id.localeCompare(b.id)
            )[0];

          const card = {
            available:
              cards !== null,

            exists:
              cards
                ? Boolean(selectedCard)
                : null,

            id:
              selectedCard?.id || null,

            status:
              cards
                ? lower(
                    selectedCard?.card_status ||
                    selectedCard?.status
                  ) || "not_configured"
                : "unavailable",

            type:
              text(selectedCard?.card_type) ||
              "virtual",

            provider:
              text(selectedCard?.provider) ||
              "lithic",

            lastFour:
              /^\d{4}$/.test(
                text(selectedCard?.last_four)
              )
                ? text(selectedCard.last_four)
                : null,

            paused:
              selectedCard
                ? selectedCard.card_paused === true
                : false,

            availableBalanceCents:
              null,

            availableBalance:
              null,

            lifetimeLoadedCents:
              null,

            lifetimeLoaded:
              null,

            createdAt:
              iso(selectedCard?.created_at),

            updatedAt:
              iso(selectedCard?.updated_at),

            liveProviderVerified:
              false,
          };

          const money =
            ledger?.byMember.get(signup.id);

          const pool =
            pools?.get(signup.id);

          const allowance = {
            exists:
              Boolean(money),

            dataAvailable:
              Boolean(money),

            ledgerSource:
              "clr",

            pendingCents:
              money?.balances.held ?? null,

            pending:
              dollars(money?.balances.held),

            approvedCents:
              null,

            approved:
              null,

            availableCents:
              money?.balances.available ?? null,

            available:
              dollars(money?.balances.available),

            reservedCents:
              money?.balances.reserved ?? null,

            reserved:
              dollars(money?.balances.reserved),

            processingCents:
              money?.balances.processing ?? null,

            processing:
              dollars(money?.balances.processing),

            paidCents:
              money?.settled ?? null,

            paid:
              dollars(money?.settled),

            lifetimeLoadedCents:
              null,

            lifetimeLoaded:
              null,

            lifetimeSpentCents:
              null,

            lifetimeSpent:
              null,

            liveCardBalanceVerified:
              false,
          };

          const referral = {
            available:
              Boolean(links),

            direct:
              links
                ? direct.get(signup.id) || 0
                : null,

            team:
              links
                ? team.get(signup.id) || 0
                : null,

            pending:
              null,

            rewarded:
              null,

            earned:
              dollars(money?.referralEarned),

            earnedCents:
              money?.referralEarned ?? null,

            heldRewardCount:
              money?.heldReferralCount ?? null,

            rewardBasis:
              "recorded_nonreversed_awards_including_held",

            signupCountsAreEarnings:
              false,
          };

          referral.total =
            links
              ? referral.direct + referral.team
              : null;

          const growthPool = {
            available:
              Boolean(pool),

            contributed:
              pool ? pool.count > 0 : null,

            contributionAmount:
              dollars(pool?.cents),

            contributionCents:
              pool?.cents ?? null,

            contributionCount:
              pool?.count ?? null,

            personalReward:
              false,

            payoutIntervalMonths:
              3,

            requiresReview:
              pool?.requiresReview ?? true,
          };

          const profileState = {
            available:
              tables.profiles !== null,

            exists:
              Boolean(profile),

            id:
              profile?.id || null,

            role,
            tier,

            memberStatus:
              text(profile?.member_status),

            referralCode:
              text(profile?.referral_code) ||
              null,

            avatarUrl:
              text(profile?.avatar_url) ||
              null,

            lastLoginAt:
              iso(profile?.last_login_at),

            isAdminOperator:
              isOperator,

            isSuperAdmin:
              adminRole?.is_super_admin === true,

            roleDisplayGrantsNoAuthorization:
              true,
          };

          const onboard =
            profile
              ? onboarding?.get(profile.id)
              : null;

          const oldReward =
            profile
              ? rewardAccounts?.get(profile.id)
              : null;

          const supportIds =
            tables.support_tickets
              ? new Set(
                  tables.support_tickets
                    .filter(
                      (ticket) =>
                        ticket.member_id === signup.id ||
                        ticket.signup_id === signup.id ||
                        (
                          profile &&
                          ticket.profile_id === profile.id
                        )
                    )
                    .filter(
                      (ticket) =>
                        OPEN_SUPPORT.includes(
                          lower(ticket.status)
                        )
                    )
                    .map((ticket) => ticket.id)
                )
              : null;

          const name =
            text(signup.full_name) ||
            [
              text(signup.first_name),
              text(signup.last_name),
            ]
              .filter(Boolean)
              .join(" ");

          const state =
            e?.founderState ||
            text(signup.state).toUpperCase() ||
            null;

          const row = {
            id:
              signup.id,

            signupId:
              signup.id,

            profileId:
              profile?.id || null,

            email:
              lower(signup.email) || null,

            firstName:
              text(signup.first_name) || null,

            lastName:
              text(signup.last_name) || null,

            fullName:
              name,

            phone:
              text(signup.phone) || null,

            city:
              text(signup.city) || null,

            state,

            avatarUrl:
              profileState.avatarUrl,

            status,

            statusLabel:
              title(status),

            membershipStatus:
              status,

            paymentStatus,

            storedStatus:
              text(signup.status),

            storedMembershipStatus:
              text(signup.membership_status),

            storedPaymentStatus:
              text(signup.payment_status),

            approvalStatus:
              lower(signup.approval_status),

            active,

            paid:
              e
                ? membershipType === "founder"
                  ? founderVerified
                  : PAID.includes(
                      lower(signup.payment_status)
                    )
                : null,

            activePaid:
              active,

            paymentRequired:
              e
                ? e.reason === "MEMBERSHIP_PAYMENT_REQUIRED" &&
                  membershipType === "regular"
                : null,

            suspended:
              BLOCKED.includes(lower(signup.status)) ||
              BLOCKED.includes(
                lower(signup.membership_status)
              ) ||
              ["suspended", "revoked"].includes(
                founderRecord?.status
              ),

            membershipType,

            isLifetimeFounder:
              lifetime,

            founderState:
              e?.founderState || null,

            founderSeatNumber:
              e?.founderSeatNumber || null,

            entitlements:
              e || null,

            membershipVerified:
              Boolean(e),

            providerPaymentVerificationPerformed:
              false,

            role,

            roleLabel:
              title(role),

            tier,

            tierLabel:
              title(tier),

            activationFeeAmount:
              e
                ? membershipType === "founder"
                  ? 0
                  : PROGRAM_RULES.regular.enrollmentCents / 100
                : null,

            monthlyFeeAmount:
              e
                ? membershipType === "founder"
                  ? 0
                  : PROGRAM_RULES.regular.monthlyCents / 100
                : null,

            billingDay:
              e
                ? membershipType === "founder"
                  ? null
                  : PROGRAM_RULES.regular.monthlyBillingDay
                : null,

            stripeCustomerId:
              text(signup.stripe_customer_id) ||
              null,

            stripeSubscriptionId:
              text(signup.stripe_subscription_id) ||
              null,

            stripeCheckoutSessionId:
              text(signup.stripe_checkout_session_id) ||
              null,

            access,

            accessPerksReady:
              access.ready,

            accessMemberStatus:
              access.memberStatus,

            accessMemberIdentifier:
              access.memberIdentifier,

            accessSyncError:
              access.syncError,

            accessSyncedAt:
              access.syncedAt,

            card,

            hasCard:
              card.exists,

            cardStatus:
              card.status,

            cardId:
              card.id,

            cardLastFour:
              card.lastFour,

            growthPool,

            growthPoolContributed:
              growthPool.contributed,

            growthPoolContribution:
              growthPool.contributionAmount,

            referrals:
              referral,

            approvedReferrals:
              null,

            totalReferrals:
              referral.total,

            pendingReferrals:
              null,

            directReferrals:
              referral.direct,

            teamReferrals:
              referral.team,

            allowance,

            rewards: {
              totalEarned:
                dollars(money?.earned),

              totalEarnedCents:
                money?.earned ?? null,

              pending:
                allowance.pending,

              approved:
                null,

              available:
                allowance.available,

              reserved:
                allowance.reserved,

              processing:
                allowance.processing,

              paid:
                allowance.paid,

              lifetimeLoaded:
                null,

              lifetimeSpent:
                null,

              bonusEarnedCents:
                money?.bonusEarned ?? null,

              founderPoolEarnedCents:
                money?.founderPoolEarned ?? null,
            },

            totalEarned:
              dollars(money?.earned),

            profile:
              profileState,

            onboarding:
              onboard
                ? {
                    onboardingPercent:
                      typeof onboard.onboarding_percent === "number"
                        ? onboard.onboarding_percent
                        : null,

                    onboardingStatus:
                      text(onboard.onboarding_status),

                    profileCompleted:
                      onboard.profile_completed === true,

                    emailVerified:
                      onboard.email_verified === true,

                    firstLoginCompleted:
                      onboard.first_login_completed === true,

                    rewardsActivated:
                      onboard.rewards_activated === true,

                    updatedAt:
                      iso(onboard.updated_at),
                  }
                : null,

            rewardAccount:
              oldReward
                ? {
                    historical: true,
                    ledgerSource: "legacy_history",

                    accountStatus:
                      text(oldReward.account_status),

                    pointsAvailable:
                      Number.isFinite(oldReward.points_available)
                        ? oldReward.points_available
                        : null,

                    pointsPending:
                      Number.isFinite(oldReward.points_pending)
                        ? oldReward.points_pending
                        : null,

                    pointsLifetimeEarned:
                      Number.isFinite(oldReward.points_lifetime_earned)
                        ? oldReward.points_lifetime_earned
                        : null,

                    pointsLifetimeRedeemed:
                      Number.isFinite(oldReward.points_lifetime_redeemed)
                        ? oldReward.points_lifetime_redeemed
                        : null,
                  }
                : null,

            openSupportTickets:
              supportIds?.size ?? null,

            noteCount:
              tables.admin_notes
                ? profile
                  ? notes?.get(profile.id)?.length || 0
                  : 0
                : null,

            source:
              text(signup.source) || "website",

            signupPage:
              text(signup.signup_page) || null,

            portalLoginUrl:
              safePortalUrl(signup.portal_login_url),

            referralCode:
              text(signup.referral_code) || null,

            isAdminOperator:
              isOperator,

            isSuperAdmin:
              adminRole?.is_super_admin === true,

            joinedAt:
              iso(signup.created_at),

            createdAt:
              iso(signup.created_at),

            updatedAt:
              iso(signup.updated_at),

            lastLoginAt:
              profileState.lastLoginAt,

            requiresReview:
              !e ||
              !money ||
              !pool ||
              money.requiresReview ||
              pool.requiresReview ||
              (
                membershipType === "founder" &&
                !founderVerified
              ),
          };

          return alias(row, {
            signup_id: "signupId",
            profile_id: "profileId",
            first_name: "firstName",
            last_name: "lastName",
            full_name: "fullName",
            avatar_url: "avatarUrl",
            membership_status: "membershipStatus",
            payment_status: "paymentStatus",
            approval_status: "approvalStatus",
            payment_required: "paymentRequired",
            activation_fee_amount: "activationFeeAmount",
            monthly_fee_amount: "monthlyFeeAmount",
            billing_day: "billingDay",
            stripe_customer_id: "stripeCustomerId",
            stripe_subscription_id: "stripeSubscriptionId",
            stripe_checkout_session_id: "stripeCheckoutSessionId",
            access_perks_ready: "accessPerksReady",
            access_member_status: "accessMemberStatus",
            access_member_identifier: "accessMemberIdentifier",
            access_sync_error: "accessSyncError",
            access_synced_at: "accessSyncedAt",
            card_status: "cardStatus",
            card_id: "cardId",
            card_last_four: "cardLastFour",
            growth_pool_contributed: "growthPoolContributed",
            approved_referrals: "approvedReferrals",
            total_referrals: "totalReferrals",
            pending_referrals: "pendingReferrals",
            direct_referrals: "directReferrals",
            team_referrals: "teamReferrals",
            total_earned: "totalEarned",
            open_support_tickets: "openSupportTickets",
            note_count: "noteCount",
            signup_page: "signupPage",
            portal_login_url: "portalLoginUrl",
            referral_code: "referralCode",
            created_at: "createdAt",
            updated_at: "updatedAt",
          });
        });

      const summary =
        buildSummary(allMembers);

      const sorted = sortMembers(
        applyFilters(allMembers, filters),
        filters.sort
      );

      const total =
        sorted.length;

      const start =
        (filters.page - 1) * filters.limit;

      const members =
        sorted.slice(
          start,
          start + filters.limit
        );

      const totalPages =
        Math.max(
          1,
          Math.ceil(total / filters.limit)
        );

      Object.assign(systems, {
        profiles:
          Boolean(tables.profiles),

        adminRoles:
          Boolean(tables.admin_roles),

        rewardAccounts:
          Boolean(tables.reward_accounts),

        onboarding:
          Boolean(tables.member_onboarding),

        cards:
          Boolean(tables.member_cards),

        allowance:
          Boolean(ledger),

        allowanceTransactions:
          null,

        growthPool:
          Boolean(pools),

        referrals:
          Boolean(links),

        support:
          Boolean(tables.support_tickets),

        adminNotes:
          Boolean(tables.admin_notes),
      });

      const partial =
        Object.values(systems).some(
          (value) => value === false
        ) ||
        allMembers.some(
          (member) => member.requiresReview
        );

      const data = {
        authenticated: true,

        admin: {
          id:
            admin.id,

          email:
            text(admin.email),

          isSuperAdmin:
            admin.isSuperAdmin === true,

          permissions:
            admin.permissions,
        },

        filters: {
          ...filters,

          statuses:
            OPTIONS.status,

          activeStatus:
            filters.status,

          paymentStatuses:
            OPTIONS.payment,

          activePayment:
            filters.payment,

          accessStatuses:
            OPTIONS.access,

          activeAccess:
            filters.access,

          tiers:
            OPTIONS.tier,

          activeTier:
            filters.tier,

          roles:
            OPTIONS.role,

          activeRole:
            filters.role,

          sorts:
            OPTIONS.sort,

          activeSort:
            filters.sort,

          membershipTypes:
            OPTIONS.membershipType,
        },

        pagination: {
          page:
            filters.page,

          limit:
            filters.limit,

          total,

          totalPages,

          hasNextPage:
            filters.page < totalPages,

          hasPreviousPage:
            filters.page > 1,

          from:
            members.length
              ? start + 1
              : 0,

          to:
            members.length
              ? start + members.length
              : 0,
        },

        summary,

        systems,

        members,

        rows:
          members,

        items:
          members,

        count:
          members.length,

        total,

        readOnly:
          true,

        ledgerSource:
          "clr",

        partial,

        requiresReview:
          partial,

        independentReads:
          true,

        providerCashBalanceVerified:
          false,

        fetchedAt:
          new Date(timestamp).toISOString(),
      };

      try {
        await bounded(
          audit(req, {
            action: "admin_members_read",
            adminId: admin.id,
            returnedCount: members.length,
            partial,
          })
        );
      } catch {
        // No state changes on audit failure.
      }

      return reply(200, {
        success: true,
        ok: true,

        message:
          partial
            ? "Member directory loaded with sections requiring review."
            : "Admin members loaded successfully.",

        data,
      });
    } catch (error) {
      const safe =
        error instanceof AdminAuthError ||
        error instanceof DirectoryError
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

export default createAdminMembersHandler();