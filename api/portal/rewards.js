// api/portal/rewards.js

import {
  getAuthenticatedMember as verifyAuthenticatedMember,
} from "../../lib/member-entitlements.js";
import { getRewardDashboard as loadRewardDashboard } from "../../lib/rewards.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore,
} from "../../lib/responses.js";

import {
  clearAuthCookies,
  safeJsonParse,
  getSessionCookieName,
} from "../../lib/cookies.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../../lib/logger.js";

// File 82: original portal contracts retained; verified ledger is authoritative.
export function createPortalRewardsHandler({
  authenticate = verifyAuthenticatedMember,
  getClient = async () => (await import("../../lib/supabase-admin.js")).supabaseAdmin,
  getDashboard = loadRewardDashboard,
} = {}) {
let supabaseAdmin;
const verifiedMemberships = new WeakMap();

function redactMetadata(value) {
  if (Array.isArray(value)) return value.map(redactMetadata);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    /token|password|secret|authorization|cookie|api[-_]?key|payload|response|headers/i.test(key)
      ? "[REDACTED]" : redactMetadata(child)]));
}

function rewardsUnavailable() {
  return Object.assign(new Error("Verified reward information is unavailable."), {
    status: 503, code: "REWARDS_UNAVAILABLE",
  });
}

function verifiedMoney(value) {
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(cents) ||
      Math.abs(amount * 100 - cents) > 0.000001) throw rewardsUnavailable();
  return cents / 100;
}

// Historical opening balances come from File 80 and are scoped to the
// authenticated signup. Keep them visible without authorizing a payout.
function normalizeOpeningBalance(opening, memberId) {
  const fallback = {
    memberId,
    status: opening?.memberId === memberId &&
      opening.status === "not_recorded" ? "not_recorded" : "unavailable",
    historicalOnly: true,
    payoutEligible: null,
  };

  if (
    !opening ||
    opening.memberId !== memberId ||
    opening.status !== "recorded" ||
    opening.currency !== "USD" ||
    opening.historicalOnly !== true ||
    opening.mergedIntoCurrentLedger !== false ||
    opening.payableCents !== null ||
    !["pending_review", "reconciled"].includes(opening.reconciliationStatus) ||
    ![opening.directCents, opening.teamCents, opening.totalCents].every(
      value => Number.isSafeInteger(value) && value >= 0
    ) ||
    opening.directCents + opening.teamCents !== opening.totalCents
  ) {
    return fallback;
  }

  return {
    memberId,
    status: "recorded",
    currency: "USD",
    directCents: opening.directCents,
    teamCents: opening.teamCents,
    totalCents: opening.totalCents,
    directEarnings: opening.directCents / 100,
    teamEarnings: opening.teamCents / 100,
    totalEarnings: opening.totalCents / 100,
    reconciliationStatus: opening.reconciliationStatus,
    historicalOnly: true,
    mergedIntoCurrentLedger: false,
    payableCents: null,
    payoutEligible: null,
  };
}

async function getCanonicalDashboard(member, limit) {
  const dashboard = await getDashboard({ memberId: member.id }, { recentLimit: limit });
  const e = verifiedMemberships.get(member);
  if (dashboard?.ledgerSource !== "clr" || dashboard.historicalOnly !== false ||
      dashboard.account?.memberId !== member.id || !dashboard.entitlements ||
      ["membershipType", "membershipActive", "isLifetimeFounder", "canAccessPortal", "canUseBenefits",
       "founderState", "founderSeatNumber"].some(k => dashboard.entitlements[k] !== e[k])) {
    throw rewardsUnavailable();
  }
  for (const key of ["recentTransactions", "recentPayouts", "recentPayments", "cycles"]) {
    if (!Array.isArray(dashboard[key])) throw rewardsUnavailable();
    for (const row of dashboard[key]) {
      if (row.memberId !== member.id || row.ledgerSource !== "clr") throw rewardsUnavailable();
    }
  }
  for (const key of ["totalRewardsEarned", "totalRewardsPaid", "totalDirectReferralEarned",
    "totalOverrideEarned", "totalRecruitmentBonusEarned", "companyBuildingPending",
    "companyBuildingReleased", "totalCardleoAllocated", "totalMemberRevenueProcessed"]) {
    verifiedMoney(dashboard.account[key]);
  }
  for (const status of ["held", "available", "reserved", "processing", "paid", "reversed"]) {
    const cents = dashboard.account.rewardTotalsCentsByStatus?.[status];
    if (!Number.isSafeInteger(cents) || cents < 0) throw rewardsUnavailable();
  }
  return dashboard;
}

async function getLegacyHistory(member, limit) {
  // Historical profile IDs are explicit database links, never signup-ID guesses.
  const profileId = normalizeText(member.portal_user_id);
  const args = { memberId: member.id, profileId,
    columns: ["member_id", "signup_id", "profile_id"] };
  const result = await Promise.allSettled([
    queryOptionalSingleByMemberColumns({ ...args, table: "reward_accounts" }),
    ...["reward_transactions", "reward_payouts", "membership_payments", "membership_cycles"]
      .map(table => queryOptionalListByMemberColumns({ ...args, table, limit, orderColumn: "created_at" })),
  ]);
  const value = (i, fallback) => result[i].status === "fulfilled" ? result[i].value : fallback;
  return {
    historicalOnly: true, ledgerSource: "legacy_history", mergedIntoCurrentBalances: false,
    available: result.every(r => r.status === "fulfilled"),
    rewardAccount: value(0, null) ? normalizeRewardAccount(value(0, null), member) : null,
    transactions: redactMetadata(value(1, []).map(mapRewardTransactionRow)),
    payouts: redactMetadata(value(2, []).map(mapPayoutRow)),
    membershipPayments: value(3, []).map(mapPaymentRow),
    cycles: value(4, []).map(mapCycleRow),
  };
}

/* ==========================================================================
   CARD LEO REWARDS
   MEMBER REWARDS + ALLOWANCE CARD BRIDGE

   ROUTE
   -----
   GET /api/portal/rewards

   PURPOSE
   -------
   1. Authenticate Card Leo member
   2. Load member reward account
   3. Load member reward transactions
   4. Load member payouts
   5. Load membership payments
   6. Load membership cycles
   7. Load Access Perks status
   8. Load Card Leo member_cards state
   9. Load allowance_transactions
   10. Read verified personal rewards, including recruitment bonuses and awarded founder shares
   11. Identify approved allowance transactions ready for card funding
   12. Return safe member-facing card and allowance information

   MEMBER REWARD RULES
   -------------------
   Direct referral:
   +$7.00 to the qualifying member

   Team / override referral:
   +$1.00 to the qualifying member

   IMPORTANT
   ---------
   Growth Pool contributions are company-level accounting.
   Only an actual member-owned founder_pool award enters member rewards.
   The $2 contribution from a monthly payment never becomes personal allowance.

   Company-wide pool totals are not exposed through this route.
   Member-owned founder pool awards are reported separately.

   Unawarded company pool contributions are NOT included in:
   - memberAllowanceEarned
   - memberAllowancePaid
   - memberAllowanceAvailable
   - availableRewardsBalance
   - Card Leo virtual card balance
   - allowance funding
   - member reward transactions
   - member notices
   - member reward summaries

   Company/admin Growth Pool accounting must remain in the appropriate
   admin/company-side routes and database records.
============================================================================ */

/* ==========================================================================
   CONFIG
============================================================================ */

const DEFAULT_PORTAL_PATH =
  "/portal/index.html";

const DEFAULT_CARD_PATH =
  "/portal/card.html";

const DEFAULT_TIMEZONE =
  "America/New_York";

const DEFAULT_LIMIT =
  10;

const MAX_LIMIT =
  50;

const MEMBER_CARDS_TABLE =
  "member_cards";

const ALLOWANCE_TRANSACTIONS_TABLE =
  "allowance_transactions";

/* ==========================================================================
   ALLOWANCE STATUSES
============================================================================ */

const FUNDABLE_ALLOWANCE_STATUSES =
  new Set([
    "approved",
    "ready",
    "ready_to_fund",
    "queued",
  ]);

const PROCESSING_ALLOWANCE_STATUSES =
  new Set([
    "processing",
    "submitted",
  ]);

const FUNDED_ALLOWANCE_STATUSES =
  new Set([
    "funded",
    "completed",
    "complete",
    "settled",
    "succeeded",
  ]);

const FAILED_ALLOWANCE_STATUSES =
  new Set([
    "failed",
    "declined",
    "cancelled",
    "canceled",
    "reversed",
  ]);

/* ==========================================================================
   MEMBER STATUSES
============================================================================ */

const ACTIVE_STATUSES =
  new Set([
    "active",
    "approved",
    "invited",
    "paid",
    "current",
    "complete",
    "completed",
    "succeeded",
    "auto_approved",
  ]);

const PAID_PAYMENT_STATUSES =
  new Set([
    "paid",
    "active",
    "current",
    "succeeded",
    "complete",
    "completed",
  ]);

const ACTIVE_MEMBERSHIP_STATUSES =
  new Set([
    "active",
    "activated",
    "approved",
    "paid",
    "current",
  ]);

const INACTIVE_STATUSES =
  new Set([
    "inactive",
    "disabled",
    "suspended",
    "paused",
    "denied",
    "closed",
    "cancelled",
    "canceled",
    "unpaid",
    "past_due",
  ]);

/* ==========================================================================
   SESSION COOKIES
============================================================================ */

const SESSION_COOKIE_NAMES = [
  "cardleo_session",
  "cardleo_auth",
  "cardleo_portal_session",
  "card_leo_session",
  "member_session",
  "portal_session",
  "session",
];

/* ==========================================================================
   BASIC HELPERS
============================================================================ */

function isObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeEmail(value) {
  return normalizeText(value).toLowerCase();
}

function normalizeStatus(value) {
  return normalizeText(
    value || ""
  ).toLowerCase();
}

function normalizeTier(value) {
  const tier =
    normalizeText(
      value || "core"
    ).toLowerCase();

  if (
    [
      "core",
      "silver",
      "gold",
      "platinum",
      "vip",
    ].includes(tier)
  ) {
    return tier;
  }

  return "core";
}

function titleCase(value) {
  return String(value || "")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(
      (part) =>
        part.charAt(0).toUpperCase() +
        part.slice(1).toLowerCase()
    )
    .join(" ");
}

function money(value) {
  const num =
    Number(value || 0);

  return Number.isFinite(num)
    ? Number(num.toFixed(2))
    : 0;
}

function toCents(value) {
  const num =
    Number(value || 0);

  return Number.isFinite(num)
    ? Math.round(num * 100)
    : 0;
}

function centsToMoney(value) {
  const cents =
    Number(value || 0);

  return Number.isFinite(cents)
    ? money(cents / 100)
    : 0;
}

function getRowAmountCents(row) {
  const explicitCents =
    Number(
      row?.amount_cents
    );

  if (
    Number.isFinite(explicitCents) &&
    explicitCents !== 0
  ) {
    return Math.round(
      explicitCents
    );
  }

  return toCents(
    row?.amount || 0
  );
}

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date =
    new Date(value);

  return Number.isNaN(
    date.getTime()
  )
    ? null
    : date.toISOString();
}

function getUnixNow() {
  return Math.floor(
    Date.now() / 1000
  );
}

function toPositiveInteger(
  value,
  fallback = DEFAULT_LIMIT
) {
  const num =
    Number(value);

  if (
    !Number.isFinite(num) ||
    num <= 0
  ) {
    return fallback;
  }

  return Math.min(
    Math.floor(num),
    MAX_LIMIT
  );
}

function firstNonEmpty(
  ...values
) {
  for (
    const value of values
  ) {
    if (
      value !== undefined &&
      value !== null &&
      String(value).trim() !== ""
    ) {
      return value;
    }
  }

  return "";
}

function getClientIp(req) {
  const forwardedFor =
    req.headers?.["x-forwarded-for"] ||
    req.headers?.["x-real-ip"] ||
    req.headers?.["cf-connecting-ip"];

  if (
    typeof forwardedFor === "string" &&
    forwardedFor.trim()
  ) {
    return forwardedFor
      .split(",")[0]
      .trim();
  }

  return (
    req.socket?.remoteAddress ||
    null
  );
}

/* ==========================================================================
   COOKIE HELPERS
============================================================================ */

function parseCookies(req) {
  if (
    req?.cookies &&
    typeof req.cookies ===
      "object"
  ) {
    return req.cookies;
  }

  const header =
    req?.headers?.cookie ||
    "";

  return String(header)
    .split(";")
    .map(
      (part) =>
        part.trim()
    )
    .filter(Boolean)
    .reduce(
      (
        cookies,
        part
      ) => {
        const index =
          part.indexOf("=");

        if (
          index === -1
        ) {
          return cookies;
        }

        const name =
          part
            .slice(
              0,
              index
            )
            .trim();

        const value =
          part
            .slice(
              index + 1
            )
            .trim();

        if (!name) {
          return cookies;
        }

        try {
          cookies[name] =
            decodeURIComponent(
              value
            );
        } catch {
          cookies[name] =
            value;
        }

        return cookies;
      },
      {}
    );
}

function parseJsonObject(
  value
) {
  if (
    isObject(value)
  ) {
    return value;
  }

  const raw =
    normalizeText(value);

  if (!raw) {
    return null;
  }

  const parsed =
    safeJsonParse(
      raw,
      null
    );

  if (
    isObject(parsed)
  ) {
    return parsed;
  }

  try {
    const decoded =
      Buffer
        .from(
          raw,
          "base64"
        )
        .toString(
          "utf8"
        );

    const parsedBase64 =
      safeJsonParse(
        decoded,
        null
      );

    if (
      isObject(
        parsedBase64
      )
    ) {
      return parsedBase64;
    }
  } catch {
    // Ignore invalid base64.
  }

  try {
    const normalized =
      raw
        .replace(
          /-/g,
          "+"
        )
        .replace(
          /_/g,
          "/"
        );

    const padded =
      normalized.padEnd(
        Math.ceil(
          normalized.length /
          4
        ) * 4,
        "="
      );

    const decoded =
      Buffer
        .from(
          padded,
          "base64"
        )
        .toString(
          "utf8"
        );

    const parsedBase64Url =
      safeJsonParse(
        decoded,
        null
      );

    if (
      isObject(
        parsedBase64Url
      )
    ) {
      return parsedBase64Url;
    }
  } catch {
    // Ignore invalid base64url.
  }

  return null;
}

function readSessionCookie(
  req
) {
  const cookies =
    parseCookies(req);

  const configuredName =
    typeof getSessionCookieName ===
    "function"
      ? getSessionCookieName()
      : "";

  const names =
    Array.from(
      new Set(
        [
          configuredName,
          ...SESSION_COOKIE_NAMES,
        ]
          .map(
            normalizeText
          )
          .filter(Boolean)
      )
    );

  for (
    const name of names
  ) {
    const raw =
      cookies[name];

    if (!raw) {
      continue;
    }

    const parsed =
      parseJsonObject(
        raw
      );

    if (
      isObject(parsed)
    ) {
      return {
        cookieName:
          name,

        raw,

        data:
          parsed,
      };
    }
  }

  return null;
}

function getSessionExpiresAt(
  sessionMeta
) {
  const session =
    sessionMeta?.data ||
    {};

  const candidates = [
    session.expires_at,
    session.expiresAt,
    session.exp,
    session.session?.expires_at,
    session.session?.expiresAt,
  ];

  for (
    const candidate
    of candidates
  ) {
    const num =
      Number(candidate);

    if (
      Number.isFinite(num) &&
      num > 0
    ) {
      return num;
    }
  }

  return 0;
}

function isSessionExpired(
  sessionMeta
) {
  const expiresAt =
    getSessionExpiresAt(
      sessionMeta
    );

  if (!expiresAt) {
    return true;
  }

  return (
    expiresAt <=
    getUnixNow()
  );
}

function getSessionMemberId(
  sessionMeta
) {
  const session =
    sessionMeta?.data ||
    {};

  const member =
    isObject(
      session.member
    )
      ? session.member
      : {};

  const profile =
    isObject(
      session.profile
    )
      ? session.profile
      : {};

  const user =
    isObject(
      session.user
    )
      ? session.user
      : {};

  const metadata =
    isObject(
      user.user_metadata
    )
      ? user.user_metadata
      : {};

  return normalizeText(
    member.id ||
      member.signupId ||
      member.signup_id ||
      member.memberId ||
      member.member_id ||
      profile.id ||
      profile.signupId ||
      profile.signup_id ||
      profile.memberId ||
      profile.member_id ||
      user.id ||
      metadata.signupId ||
      metadata.signup_id ||
      metadata.memberId ||
      metadata.member_id ||
      session.signupId ||
      session.signup_id ||
      session.memberId ||
      session.member_id ||
      session.id
  );
}

function getSessionEmail(
  sessionMeta
) {
  const session =
    sessionMeta?.data ||
    {};

  const member =
    isObject(
      session.member
    )
      ? session.member
      : {};

  const profile =
    isObject(
      session.profile
    )
      ? session.profile
      : {};

  const user =
    isObject(
      session.user
    )
      ? session.user
      : {};

  const metadata =
    isObject(
      user.user_metadata
    )
      ? user.user_metadata
      : {};

  return normalizeEmail(
    member.email ||
      profile.email ||
      user.email ||
      metadata.email ||
      session.email ||
      session.userEmail
  );
}

/* ==========================================================================
   SUPABASE OPTIONAL TABLE SUPPORT
============================================================================ */

function isMissingOptionalTableOrColumn(
  error
) {
  const code =
    String(
      error?.code ||
      ""
    );

  const message =
    String(
      error?.message ||
      ""
    ).toLowerCase();

  const details =
    String(
      error?.details ||
      ""
    ).toLowerCase();

  return (
    code === "42P01" ||
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||

    message.includes(
      "does not exist"
    ) ||

    message.includes(
      "could not find"
    ) ||

    message.includes(
      "schema cache"
    ) ||

    details.includes(
      "does not exist"
    ) ||

    details.includes(
      "could not find"
    ) ||

    details.includes(
      "schema cache"
    )
  );
}

/* ==========================================================================
   MEMBER DISPLAY
============================================================================ */

function getDisplayName(
  member
) {
  const fullName =
    normalizeText(
      member?.full_name
    );

  if (fullName) {
    return fullName;
  }

  const joined =
    [
      member?.first_name,
      member?.last_name,
    ]
      .map(
        normalizeText
      )
      .filter(Boolean)
      .join(" ");

  return (
    joined ||
    "Card Leo Member"
  );
}

/* ==========================================================================
   PORTAL ACCESS
============================================================================ */

function hasPortalAccess(
  member
) {
  if (!member) {
    return false;
  }

  const entitlement = verifiedMemberships.get(member);
  if (!entitlement || !entitlement.canAccessPortal || !entitlement.membershipActive ||
      !entitlement.canUseBenefits) return false;
  if (entitlement.membershipType === "founder") return entitlement.isLifetimeFounder === true;

  const status =
    normalizeStatus(
      member.status
    );

  const paymentStatus =
    normalizeStatus(
      member.payment_status
    );

  const membershipStatus =
    normalizeStatus(
      member.membership_status
    );

  const approvalStatus =
    normalizeStatus(
      member.approval_status
    );

  if (
    INACTIVE_STATUSES.has(
      status
    ) ||
    INACTIVE_STATUSES.has(
      paymentStatus
    ) ||
    INACTIVE_STATUSES.has(
      membershipStatus
    ) ||
    INACTIVE_STATUSES.has(
      approvalStatus
    )
  ) {
    return false;
  }

  return (
    ACTIVE_STATUSES.has(
      status
    ) ||
    PAID_PAYMENT_STATUSES.has(
      paymentStatus
    ) ||
    ACTIVE_MEMBERSHIP_STATUSES.has(
      membershipStatus
    ) ||
    ACTIVE_STATUSES.has(
      approvalStatus
    )
  );
}

function normalizeMemberStatus(
  member
) {
  if (!member) {
    return "pending";
  }

  if (
    hasPortalAccess(
      member
    )
  ) {
    return "active";
  }

  const status =
    normalizeStatus(
      member.status
    );

  if (
    [
      "pending",
      "reviewing",
      "",
    ].includes(
      status
    )
  ) {
    return "pending";
  }

  if (
    [
      "disabled",
      "suspended",
      "paused",
    ].includes(
      status
    )
  ) {
    return "suspended";
  }

  if (
    [
      "denied",
      "closed",
      "cancelled",
      "canceled",
    ].includes(
      status
    )
  ) {
    return status;
  }

  return (
    status ||
    "pending"
  );
}

/* ==========================================================================
   ACCESS PERKS
============================================================================ */

function getAccessMemberStatus(
  member
) {
  return normalizeText(
    member?.access_member_status ||
    "pending"
  );
}

function getAccessPerksReady(
  member
) {
  const raw =
    member?.access_perks_ready;

  if (
    typeof raw ===
    "boolean"
  ) {
    return raw;
  }

  return (
    getAccessMemberStatus(
      member
    ).toUpperCase() ===
    "OPEN"
  );
}

function buildAccessPayload(
  member
) {
  const accessMemberStatus =
    getAccessMemberStatus(
      member
    );

  const accessPerksReady = hasPortalAccess(member) && getAccessPerksReady(member) &&
    !["SUSPEND", "SUSPENDED"].includes(accessMemberStatus.toUpperCase()) &&
    Boolean(normalizeText(member?.access_member_identifier));

  return {
    member_identifier:
      normalizeText(
        member
          ?.access_member_identifier
      ),

    member_customer_identifier:
      normalizeText(
        member
          ?.access_member_identifier
      ),

    member_status:
      accessMemberStatus,

    status:
      accessMemberStatus,

    synced_at:
      member
        ?.access_synced_at ||
      null,

    suspended_at:
      member
        ?.access_suspended_at ||
      null,

    sync_error:
      normalizeText(member?.access_sync_error) ? "Access member synchronization needs review." : "",

    perks_ready:
      accessPerksReady,

    benefits_ready:
      accessPerksReady,

    ready:
      accessPerksReady,
  };
}

/* ==========================================================================
   SANITIZE MEMBER
============================================================================ */

function sanitizeMember(
  member
) {
  if (!member) {
    return null;
  }

  const tier =
    normalizeTier(
      member.tier ||
      "core"
    );

  const portalAccess =
    hasPortalAccess(
      member
    );

  const access =
    buildAccessPayload(
      member
    );

  const status =
    normalizeStatus(
      member.status
    ) ||
    "pending";

  const paymentStatus =
    normalizeStatus(
      member.payment_status
    );

  const membershipStatus =
    normalizeStatus(
      member.membership_status
    );

  const approvalStatus =
    normalizeStatus(
      member.approval_status
    );

  return {
    entitlements: verifiedMemberships.get(member) || null,
    membershipType: verifiedMemberships.get(member)?.membershipType || "regular",
    membership_type: verifiedMemberships.get(member)?.membershipType || "regular",
    isLifetimeFounder: verifiedMemberships.get(member)?.isLifetimeFounder === true,
    founderState: verifiedMemberships.get(member)?.founderState || null,
    founderSeatNumber: verifiedMemberships.get(member)?.founderSeatNumber || null,
    monthlyFeeAmount: verifiedMemberships.get(member)?.membershipType === "founder" ? 0 : 20,
    activationFeeAmount: verifiedMemberships.get(member)?.membershipType === "founder" ? 0 : 25,
    monthly_fee_amount: verifiedMemberships.get(member)?.membershipType === "founder" ? 0 : 20,
    activation_fee_amount: verifiedMemberships.get(member)?.membershipType === "founder" ? 0 : 25,
    billingDay: verifiedMemberships.get(member)?.membershipType === "founder" ? null : 10,

    id:
      member.id ||
      null,

    signupId:
      member.id ||
      null,

    signup_id:
      member.id ||
      null,

    portalUserId:
      member.portal_user_id ||
      null,

    portal_user_id:
      member.portal_user_id ||
      null,

    email:
      member.email ||
      null,

    firstName:
      member.first_name ||
      "",

    first_name:
      member.first_name ||
      "",

    lastName:
      member.last_name ||
      "",

    last_name:
      member.last_name ||
      "",

    fullName:
      getDisplayName(
        member
      ),

    full_name:
      getDisplayName(
        member
      ),

    name:
      getDisplayName(
        member
      ),

    phone:
      member.phone ||
      "",

    city:
      member.city ||
      "",

    state:
      member.state ||
      "",

    interest:
      member.interest ||
      "",

    goals:
      member.goals ||
      "",

    status:
      portalAccess
        ? "active"
        : status,

    payment_status:
      paymentStatus,

    membership_status:
      portalAccess
        ? "active"
        : membershipStatus,

    approval_status:
      portalAccess
        ? "approved"
        : approvalStatus,

    paymentStatus,

    membershipStatus:
      portalAccess
        ? "active"
        : membershipStatus,

    approvalStatus:
      portalAccess
        ? "approved"
        : approvalStatus,

    memberStatus:
      normalizeMemberStatus(
        member
      ),

    tier,

    tierLabel:
      titleCase(
        tier
      ),

    referralCode:
      member.referral_code ||
      "",

    referral_code:
      member.referral_code ||
      "",

    portalLoginUrl:
      member.portal_login_url ||
      DEFAULT_PORTAL_PATH,

    portal_login_url:
      member.portal_login_url ||
      DEFAULT_PORTAL_PATH,

    portalAccess,

    portal_access:
      portalAccess,

    accessLevel:
      "member",

    access_level:
      "member",

    stripeCustomerId:
      member.stripe_customer_id ||
      "",

    stripe_customer_id:
      member.stripe_customer_id ||
      "",

    stripeSubscriptionId:
      member.stripe_subscription_id ||
      "",

    stripe_subscription_id:
      member.stripe_subscription_id ||
      "",

    stripeCheckoutSessionId:
      member.stripe_checkout_session_id ||
      "",

    stripe_checkout_session_id:
      member.stripe_checkout_session_id ||
      "",

    accessMemberIdentifier:
      access.member_identifier,

    access_member_identifier:
      access.member_identifier,

    accessMemberStatus:
      access.member_status,

    access_member_status:
      access.member_status,

    accessSyncedAt:
      access.synced_at,

    access_synced_at:
      access.synced_at,

    accessSuspendedAt:
      access.suspended_at,

    access_suspended_at:
      access.suspended_at,

    accessSyncError:
      access.sync_error,

    access_sync_error:
      access.sync_error,

    accessPerksReady:
      access.perks_ready,

    access_perks_ready:
      access.perks_ready,

    benefitsReady:
      access.benefits_ready,

    benefits_ready:
      access.benefits_ready,

    emailVerified:
      Boolean(
        member.email_verified
      ),

    emailVerifiedAt:
      member.email_verified_at ||
      null,

    email_verified:
      Boolean(
        member.email_verified
      ),

    email_verified_at:
      member.email_verified_at ||
      null,

    joinedAt:
      member.created_at ||
      null,

    createdAt:
      member.created_at ||
      null,

    updatedAt:
      member.updated_at ||
      null,

    created_at:
      member.created_at ||
      null,

    updated_at:
      member.updated_at ||
      null,

    role:
      "member",
  };
}

/* ==========================================================================
   SIGNUP SELECT
============================================================================ */

function getSignupSelectFields({
  extended = true,
} = {}) {
  const base = [
    "id",
    "email",
    "status",
    "first_name",
    "last_name",
    "full_name",
    "phone",
    "city",
    "state",
    "interest",
    "created_at",
    "updated_at",
    "portal_login_url",
    "portal_user_id",
  ];

  if (!extended) {
    return base.join(
      ", "
    );
  }

  return [
    ...base,

    "goals",
    "tier",
    "referral_code",

    "email_verified",
    "email_verified_at",

    "payment_status",
    "membership_status",
    "approval_status",

    "activation_fee_amount",
    "monthly_fee_amount",
    "billing_day",

    "stripe_customer_id",
    "stripe_subscription_id",
    "stripe_checkout_session_id",

    "access_member_identifier",
    "access_member_status",
    "access_synced_at",
    "access_suspended_at",
    "access_sync_error",
    "access_perks_ready",
  ].join(
    ", "
  );
}

function hydrateFallbackSignupRecord(
  row
) {
  if (!row) {
    return null;
  }

  return {
    ...row,

    goals:
      "",

    tier:
      "core",

    referral_code:
      "",

    email_verified:
      false,

    email_verified_at:
      null,

    payment_status:
      "",

    membership_status:
      "",

    approval_status:
      "",

    activation_fee_amount:
      25,

    monthly_fee_amount:
      20,

    billing_day:
      10,

    stripe_customer_id:
      "",

    stripe_subscription_id:
      "",

    stripe_checkout_session_id:
      "",

    access_member_identifier:
      "",

    access_member_status:
      "pending",

    access_synced_at:
      null,

    access_suspended_at:
      null,

    access_sync_error:
      "",

    access_perks_ready:
      false,
  };
}

/* ==========================================================================
   MEMBER LOOKUP
============================================================================ */

async function getSignupRecord({ signupId, email }) {
  if (!signupId && !email) return { data: null, error: null };
  let query = supabaseAdmin.from("signups").select("*").limit(1);
  query = signupId ? query.eq("id", signupId) : query.ilike("email", email);
  return await query.maybeSingle();
}

async function getAuthenticatedMember(req, res) {
  const context = await authenticate(req);
  const e = context?.entitlements;
  if (!context?.member?.id || !isObject(e) || !["regular", "founder"].includes(e.membershipType) ||
      ["membershipActive", "canAccessPortal", "canUseBenefits", "isLifetimeFounder", "requiresMonthlyPayment"]
        .some(k => typeof e[k] !== "boolean")) throw rewardsUnavailable();
  supabaseAdmin ||= await getClient();
  const { data: row, error } = await getSignupRecord({ signupId: context.member.id });
  if (error || row?.id !== context.member.id) throw rewardsUnavailable();
  for (const field of ["status", "payment_status", "membership_status"]) {
    if (normalizeStatus(row[field]) !== normalizeStatus(context.member[field])) throw rewardsUnavailable();
  }
  const member = { ...row };
  verifiedMemberships.set(member, Object.freeze({ ...e, payoutEligible: null, requiresPayoutChecks: true }));
  if (e.membershipType === "founder") {
    member.state = e.founderState;
    if (e.isLifetimeFounder && e.membershipActive && e.canAccessPortal && e.canUseBenefits) {
      member.status = "active"; member.payment_status = "paid"; member.membership_status = "active";
    }
  }
  if (!hasPortalAccess(member)) {
    const founder = e.membershipType === "founder";
    const requiresPayment = !founder && e.canAccessPortal && e.requiresMonthlyPayment && !e.membershipActive;
    return { member: null, response: forbidden(res,
      founder ? "Your founder membership requires review." : "Your membership is not currently active.",
      { authenticated: true, member: sanitizeMember(member), entitlements: verifiedMemberships.get(member),
        requires_payment: requiresPayment, requiresPayment,
        redirectTo: founder ? "/founders.html" : "/signup.html?status=payment_required" }) };
  }
  return { member, response: null };
}

async function queryOptionalSingleByMemberColumns({
  table,
  memberId,
  profileId = "",
  columns,
}) {
  for (
    const column
    of columns
  ) {
    const ownerId = column === "profile_id" ? profileId : memberId;
    if (!ownerId) continue;
    const {
      data,
      error,
    } =
      await supabaseAdmin
        .from(
          table
        )
        .select("*")
        .eq(
          column,
          ownerId
        )
        .maybeSingle();

    if (!error) {
      return (
        data ||
        null
      );
    }

    if (
      isMissingOptionalTableOrColumn(
        error
      )
    ) {
      continue;
    }

    throw error;
  }

  return null;
}

async function queryOptionalListByMemberColumns({
  table,
  memberId,
  profileId = "",
  columns,
  limit =
    DEFAULT_LIMIT,
  orderColumn =
    "created_at",
}) {
  for (
    const column
    of columns
  ) {
    const ownerId = column === "profile_id" ? profileId : memberId;
    if (!ownerId) continue;
    let query =
      supabaseAdmin
        .from(
          table
        )
        .select("*")
        .eq(
          column,
          ownerId
        )
        .limit(
          limit
        );

    if (
      orderColumn
    ) {
      query =
        query.order(
          orderColumn,
          {
            ascending:
              false,
          }
        );
    }

    const {
      data,
      error,
    } =
      await query;

    if (!error) {
      return (
        data ||
        []
      );
    }

    if (
      isMissingOptionalTableOrColumn(
        error
      )
    ) {
      continue;
    }

    throw error;
  }

  return [];
}

/* ==========================================================================
   MEMBER CARD LOOKUP
============================================================================ */

async function getOptionalMemberCard(
  memberId
) {
  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from(
        MEMBER_CARDS_TABLE
      )
      .select("*")
      .eq(
        "member_id",
        memberId
      )
      .maybeSingle();

  if (!error) {
    return {
      available:
        true,

      record:
        data ||
        null,
    };
  }

  if (
    isMissingOptionalTableOrColumn(
      error
    )
  ) {
    return {
      available:
        false,

      record:
        null,
    };
  }

  throw error;
}

/* ==========================================================================
   ALLOWANCE TRANSACTION LOOKUP
============================================================================ */

async function getOptionalAllowanceTransactions(
  memberId,
  limit = MAX_LIMIT
) {
  const safeLimit =
    Math.min(
      Math.max(
        Number(limit) ||
          DEFAULT_LIMIT,
        1
      ),
      MAX_LIMIT
    );

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from(
        ALLOWANCE_TRANSACTIONS_TABLE
      )
      .select("*")
      .eq(
        "member_id",
        memberId
      )
      .order(
        "created_at",
        {
          ascending:
            false,
        }
      )
      .limit(
        safeLimit
      );

  if (!error) {
    return {
      available:
        true,

      rows:
        data ||
        [],
    };
  }

  if (
    isMissingOptionalTableOrColumn(
      error
    )
  ) {
    return {
      available:
        false,

      rows:
        [],
    };
  }

  throw error;
}

/* ==========================================================================
   ALLOWANCE TRANSACTION MAPPER
============================================================================ */

function mapAllowanceTransactionRow(
  row,
  index = 0
) {
  const amountCents =
    Math.abs(
      getRowAmountCents(
        row
      )
    );

  const status =
    normalizeStatus(
      row?.status ||
        "pending"
    );

  const direction =
    normalizeStatus(
      row?.direction ||
        row?.transaction_type ||
        row?.type ||
        "credit"
    );

  return {
    id:
      firstNonEmpty(
        row?.id,
        `allowance-${index + 1}`
      ),

    memberId:
      firstNonEmpty(
        row?.member_id,
        row?.signup_id,
        row?.profile_id,
        ""
      ),

    amountCents,

    amount:
      centsToMoney(
        amountCents
      ),

    currency:
      normalizeText(
        row?.currency ||
          row?.currency_code ||
          "USD"
      ),

    direction,

    status,

    source:
      normalizeText(
        row?.source ||
          ""
      ),

    sourceRewardId:
      firstNonEmpty(
        row?.source_reward_id,
        row?.reward_id,
        row?.reference_id,
        ""
      ),

    description:
      normalizeText(
        row?.description ||
          ""
      ),

    provider:
      normalizeText(
        row?.provider ||
          ""
      ),

    providerStatus:
      normalizeText(
        row?.provider_status ||
          ""
      ),

    providerTransactionToken: null,
    idempotencyKey: null,

    fundedAt:
      safeDate(
        row?.funded_at
      ),

    createdAt:
      safeDate(
        row?.created_at
      ),

    updatedAt:
      safeDate(
        row?.updated_at
      ),
  };
}

/* ==========================================================================
   MEMBER CARD RESPONSE
============================================================================ */

function buildMemberCardPayload(
  memberCardState
) {
  const record =
    memberCardState
      ?.record ||
    null;

  if (!record) {
    return {
      databaseReady:
        Boolean(
          memberCardState
            ?.available
        ),

      exists:
        false,

      provider:
        "lithic",

      accountHolderCreated:
        false,

      accountCreated:
        false,

      cardCreated:
        false,

      cardStatus:
        "not_created",

      cardType:
        null,

      lastFour:
        null,

      maskedNumber:
        null,

      href:
        DEFAULT_CARD_PATH,
    };
  }

  const lastFour =
    normalizeText(
      record.last_four
    );

  return {
    databaseReady:
      Boolean(
        memberCardState
          ?.available
      ),

    exists:
      true,

    provider:
      normalizeText(
        record.provider ||
          "lithic"
      ),

    accountHolderCreated:
      Boolean(
        normalizeText(
          record
            .lithic_account_holder_token
        )
      ),

    accountCreated:
      Boolean(
        normalizeText(
          record
            .lithic_account_token
        )
      ),

    cardCreated:
      Boolean(
        normalizeText(
          record
            .lithic_card_token
        )
      ),

    accountHolderStatus:
      normalizeText(
        record
          .lithic_account_holder_status
      ),

    cardStatus:
      normalizeText(
        record.card_status ||
          "not_created"
      ),

    cardType:
      normalizeText(
        record.card_type
      ),

    lastFour:
      lastFour ||
      null,

    maskedNumber:
      lastFour
        ? `•••• •••• •••• ${lastFour}`
        : null,

    spendLimitCents:
      record
        .spend_limit_cents === null ||
      record
        .spend_limit_cents === undefined
        ? null
        : Number(
            record
              .spend_limit_cents
          ),

    spendLimit:
      record
        .spend_limit_cents === null ||
      record
        .spend_limit_cents === undefined
        ? null
        : centsToMoney(
            record
              .spend_limit_cents
          ),

    href:
      DEFAULT_CARD_PATH,

    createdAt:
      safeDate(
        record.created_at
      ),

    updatedAt:
      safeDate(
        record.updated_at
      ),
  };
}

/* ==========================================================================
   REWARD SORTING
============================================================================ */

function sortByDateDesc(
  items,
  keys = [
    "postedAt",
    "paidAt",
    "createdAt",
  ]
) {
  return [
    ...items,
  ].sort(
    (
      a,
      b
    ) => {
      const aValue =
        keys
          .map(
            (key) =>
              a?.[key]
          )
          .find(Boolean);

      const bValue =
        keys
          .map(
            (key) =>
              b?.[key]
          )
          .find(Boolean);

      const aTime =
        new Date(
          aValue ||
            0
        ).getTime();

      const bTime =
        new Date(
          bValue ||
            0
        ).getTime();

      return (
        bTime -
        aTime
      );
    }
  );
}

/* ==========================================================================
   REWARD TRANSACTION MAPPER
============================================================================ */

function normalizeRewardStatus(
  value
) {
  const status =
    normalizeText(
      value
    ).toLowerCase();

  if (!status) {
    return "posted";
  }

  return status;
}

function mapRewardTransactionRow(
  row,
  index = 0
) {
  const amount =
    money(
      row.amount
    );

  return {
    id:
      firstNonEmpty(
        row.id,
        `reward-tx-${index + 1}`
      ),

    title:
      firstNonEmpty(
        row.title,
        titleCase(
          row.transaction_type ||
            row.type ||
            "reward activity"
        )
      ),

    description:
      firstNonEmpty(
        row.description,
        `${amount.toFixed(2)} ${
          row.currency_code ||
          "USD"
        } • ${titleCase(
          row.transaction_status ||
            row.status ||
            "posted"
        )}`
      ),

    status:
      normalizeRewardStatus(
        row.transaction_status ||
          row.status ||
          "posted"
      ),

    amount,

    type:
      firstNonEmpty(
        row.transaction_type,
        row.type,
        "manual_adjustment"
      ),

    referenceType:
      firstNonEmpty(
        row.reference_type,
        row.referenceType,
        ""
      ),

    referenceId:
      firstNonEmpty(
        row.reference_id,
        row.referenceId,
        ""
      ),

    currencyCode:
      row.currency_code ||
      "USD",

    postedAt:
      safeDate(
        row.posted_at ||
          row.occurred_at ||
          row.created_at
      ),

    createdAt:
      safeDate(
        row.created_at
      ),

    metadata:
      isObject(
        row.metadata
      )
        ? row.metadata
        : {},

    sourceProfileId:
      firstNonEmpty(
        row.source_profile_id,
        row.sourceProfileId,
        ""
      ),

    relatedProfileId:
      firstNonEmpty(
        row.related_profile_id,
        row.relatedProfileId,
        ""
      ),
  };
}

/* ==========================================================================
   PAYOUT MAPPER
============================================================================ */

function mapPayoutRow(
  row,
  index = 0
) {
  return {
    id:
      firstNonEmpty(
        row.id,
        `reward-payout-${index + 1}`
      ),

    payoutType:
      firstNonEmpty(
        row.payout_type,
        row.payoutType,
        row.type,
        "manual"
      ),

    payoutStatus:
      firstNonEmpty(
        row.payout_status,
        row.payoutStatus,
        row.status,
        "pending"
      ),

    amount:
      money(
        row.amount
      ),

    periodStart:
      safeDate(
        row.period_start ||
          row.periodStart
      ),

    periodEnd:
      safeDate(
        row.period_end ||
          row.periodEnd
      ),

    paidAt:
      safeDate(
        row.paid_at ||
          row.paidAt ||
          row.created_at
      ),

    notes:
      firstNonEmpty(
        row.notes,
        ""
      ),

    externalPayoutId:
      firstNonEmpty(
        row.external_payout_id,
        row.externalPayoutId,
        ""
      ),

    metadata:
      isObject(
        row.metadata
      )
        ? row.metadata
        : {},

    createdAt:
      safeDate(
        row.created_at
      ),
  };
}

/* ==========================================================================
   PAYMENT MAPPER
============================================================================ */

function mapPaymentRow(
  row,
  index = 0
) {
  return {
    id:
      firstNonEmpty(
        row.id,
        `membership-payment-${index + 1}`
      ),

    paymentMonth:
      Number(
        row.payment_month ||
          row.paymentMonth ||
          0
      ),

    amountCharged:
      money(
        row.amount_charged ||
          row.amountCharged ||
          row.amount
      ),

    cardleoAmount:
      money(
        row.cardleo_amount ||
          row.cardleoAmount
      ),

    directReferralAmount:
      money(
        row.direct_referral_amount ||
          row.directReferralAmount
      ),

    overrideAmount:
      money(
        row.override_amount ||
          row.overrideAmount
      ),

    paymentStatus:
      firstNonEmpty(
        row.payment_status,
        row.paymentStatus,
        row.status,
        "paid"
      ),

    billingPeriodStart:
      safeDate(
        row.billing_period_start ||
          row.billingPeriodStart
      ),

    billingPeriodEnd:
      safeDate(
        row.billing_period_end ||
          row.billingPeriodEnd
      ),

    paidAt:
      safeDate(
        row.paid_at ||
          row.paidAt ||
          row.created_at
      ),

    externalPaymentId:
      firstNonEmpty(
        row.external_payment_id,
        row.externalPaymentId,
        ""
      ),

    createdAt:
      safeDate(
        row.created_at
      ),
  };
}

/* ==========================================================================
   CYCLE MAPPER
============================================================================ */

function mapCycleRow(
  row,
  index = 0
) {
  return {
    id:
      firstNonEmpty(
        row.id,
        `membership-cycle-${index + 1}`
      ),

    cycleNumber:
      Number(
        row.cycle_number ||
          row.cycleNumber ||
          index + 1
      ),

    cycleStartDate:
      safeDate(
        row.cycle_start_date ||
          row.cycleStartDate
      ),

    cycleEndDate:
      safeDate(
        row.cycle_end_date ||
          row.cycleEndDate
      ),

    paidMonthsCount:
      Number(
        row.paid_months_count ||
          row.paidMonthsCount ||
          0
      ),

    requiredPaidMonths:
      Number(
        row.required_paid_months ||
          row.requiredPaidMonths ||
          4
      ),

    cycleStatus:
      firstNonEmpty(
        row.cycle_status,
        row.cycleStatus,
        row.status,
        "open"
      ),

    completedAt:
      safeDate(
        row.completed_at ||
          row.completedAt
      ),

    releasedAt:
      safeDate(
        row.released_at ||
          row.releasedAt
      ),

    forfeitedAt:
      safeDate(
        row.forfeited_at ||
          row.forfeitedAt
      ),

    createdAt:
      safeDate(
        row.created_at
      ),
  };
}
/* ==========================================================================
   DEFAULT REWARD ACCOUNT
============================================================================ */

function buildDefaultRewardAccount(
  member
) {
  return {
    signup_id:
      member?.id ||
      null,

    member_id:
      member?.id ||
      null,

    account_status:
      hasPortalAccess(
        member
      )
        ? "active"
        : "pending",

    total_cardleo_allocated:
      0,

    total_direct_referral_earned:
      0,

    total_override_earned:
      0,

    total_member_revenue_processed:
      0,

    total_rewards_earned:
      0,

    total_rewards_paid:
      0,

    last_membership_paid_at:
      null,

    last_direct_referral_at:
      null,

    last_override_at:
      null,
  };
}

/* ==========================================================================
   NORMALIZE REWARD ACCOUNT
============================================================================ */

function normalizeRewardAccount(
  account,
  member
) {
  const base =
    account ||
    buildDefaultRewardAccount(
      member
    );

  return {
    signupId:
      base.signup_id ||
      base.signupId ||
      member?.id ||
      null,

    memberId:
      base.member_id ||
      base.memberId ||
      member?.id ||
      null,

    accountStatus:
      base.account_status ||
      base.accountStatus ||
      "active",

    totalCardleoAllocated:
      money(
        base.total_cardleo_allocated ||
        base.totalCardleoAllocated
      ),

    totalDirectReferralEarned:
      money(
        base.total_direct_referral_earned ||
        base.totalDirectReferralEarned
      ),

    totalOverrideEarned:
      money(
        base.total_override_earned ||
        base.totalOverrideEarned
      ),

    totalMemberRevenueProcessed:
      money(
        base.total_member_revenue_processed ||
        base.totalMemberRevenueProcessed
      ),

    totalRewardsEarned:
      money(
        base.total_rewards_earned ||
        base.totalRewardsEarned
      ),

    totalRewardsPaid:
      money(
        base.total_rewards_paid ||
        base.totalRewardsPaid
      ),

    lastMembershipPaidAt:
      safeDate(
        base.last_membership_paid_at ||
        base.lastMembershipPaidAt
      ),

    lastDirectReferralAt:
      safeDate(
        base.last_direct_referral_at ||
        base.lastDirectReferralAt
      ),

    lastOverrideAt:
      safeDate(
        base.last_override_at ||
        base.lastOverrideAt
      ),
  };
}

/* ==========================================================================
   TRANSACTION SUM
============================================================================ */

function sumTransactionsByType(
  transactions,
  typeIncludes
) {
  return transactions.reduce(
    (
      total,
      tx
    ) => {
      const type =
        normalizeText(
          tx.type
        ).toLowerCase();

      const matches =
        typeIncludes.some(
          (part) =>
            type.includes(
              part
            )
        );

      return matches
        ? total +
            money(
              tx.amount
            )
        : total;
    },
    0
  );
}

/* ==========================================================================
   SUMMARY

   MEMBER-FACING RULES
   -------------------
   Direct referral:
     +$7.00

   Team / override referral:
     +$1.00

   Growth Pool:
     Company/admin side only.
     Never included in this member summary.
============================================================================ */

function buildSummary({ rewardAccount, transactions, payouts, payments, cycles, member, dashboard }) {
  const account = dashboard.account;
  const totals = account.rewardTotalsCentsByStatus;
  const e = verifiedMemberships.get(member);
  const available = totals.available / 100;
  return {
    membershipMonthlyAmount: e.membershipType === "founder" ? 0 : 20,
    founderMembershipAmount: 1000,
    enrollmentAmount: e.membershipType === "founder" ? 0 : 25,
    cardleoAmount: 10, directReferralAmount: 7, overrideReferralAmount: 1,
    recruitmentBonusAmount: 100, recruitmentMilestoneSize: 10,
    totalCardleoAllocated: verifiedMoney(account.totalCardleoAllocated),
    totalDirectReferralEarned: verifiedMoney(account.totalDirectReferralEarned),
    totalOverrideEarned: verifiedMoney(account.totalOverrideEarned),
    totalRecruitmentBonusEarned: verifiedMoney(account.totalRecruitmentBonusEarned),
    founderPoolAwarded: verifiedMoney(account.companyBuildingPending + account.companyBuildingReleased),
    founderPoolPending: verifiedMoney(account.companyBuildingPending),
    founderPoolPaid: verifiedMoney(account.companyBuildingReleased),
    poolPayoutIntervalMonths: 3,
    memberAllowanceEarned: verifiedMoney(account.totalRewardsEarned),
    memberAllowancePaid: verifiedMoney(account.totalRewardsPaid),
    memberAllowanceAvailable: available,
    availableRewardsBalance: available,
    heldRewardsBalance: totals.held / 100,
    reservedRewardsBalance: totals.reserved / 100,
    processingRewardsBalance: totals.processing / 100,
    reversedRewardsAmount: totals.reversed / 100,
    totalRewardsEarned: verifiedMoney(account.totalRewardsEarned),
    totalRewardsPaid: verifiedMoney(account.totalRewardsPaid),
    transactionCount: transactions.length, payoutCount: payouts.length,
    paymentCount: payments.length, cycleCount: cycles.length,
    membershipType: e.membershipType, isLifetimeFounder: e.isLifetimeFounder,
    accessLevel: "Premium Access", statusLabel: titleCase(member.status || "Active"),
    ledgerSource: "clr", legacyBalancesIncluded: false,
    payoutEligible: null, payoutVerificationRequired: true,
    allowanceRules: {
      directReferral: "$7 from a qualifying personal recruit's paid $20 membership payment.",
      teamReferral: "$1 from a qualifying second-level recruit's paid $20 membership payment.",
      recruitmentBonus: "$100 for each additional 10 qualified personal recruits.",
      founderPool: "Only actual awarded founder shares are personal earnings. Pool distributions occur every three months.",
      payoutWindow: "Payouts require the configured schedule, a 30-day hold, four qualifying personal recruits, and payout verification.",
    },
  };
}

/* ==========================================================================
   ALLOWANCE FUNDING BRIDGE — DISPLAY ONLY; FILES 9/42 AUTHORIZE PAYOUTS
============================================================================ */

function buildAllowanceFundingPayload({ allowanceState, memberCard, summary }) {
  const rows = (allowanceState?.rows || []).map(mapAllowanceTransactionRow);
  const count = statuses => rows.filter(r => statuses.has(r.status)).length;
  return {
    databaseReady: Boolean(allowanceState?.available),
    memberCardReady: Boolean(memberCard?.databaseReady),
    cardReady: Boolean(memberCard?.cardCreated),
    canFund: false,
    requiresPayoutWorkflow: true,
    payoutEligible: null,
    fundableCount: 0, fundableAmountCents: 0, fundableAmount: 0,
    processingCount: count(PROCESSING_ALLOWANCE_STATUSES),
    processingAmountCents: null, processingAmount: null,
    fundedCount: count(FUNDED_ALLOWANCE_STATUSES),
    fundedAmountCents: null, fundedAmount: null,
    failedCount: count(FAILED_ALLOWANCE_STATUSES),
    failedAmountCents: null, failedAmount: null,
    personalRewardBalance: summary.memberAllowanceAvailable,
    personalRewardBalanceCents: toCents(summary.memberAllowanceAvailable),
    fundable: [], recent: rows.slice(0, DEFAULT_LIMIT),
    recentRecordsArePayoutAuthorization: false,
    fundEndpoint: "/api/cards/fund-allowance",
    cardEndpoint: "/api/cards/member-card", cardPage: DEFAULT_CARD_PATH,
    message: "Reward balances are display information. Card loads require verified payout processing; an approved legacy allowance row alone cannot authorize funding.",
  };
}

function buildNotices({
  member,
  rewardAccount,
  access,
}) {
  const notices =
    [];

  if (
    !member
      ?.email_verified &&
    !member
      ?.email_verified_at
  ) {
    notices.push({
      id:
        "verify-email",

      type:
        "warning",

      title:
        "Verify Your Email",

      body:
        "Verify your email address to complete account setup and strengthen reward eligibility.",
    });
  }

  if (
    rewardAccount
      .totalRewardsEarned <=
    0
  ) {
    notices.push({
      id:
        "rewards-start",

      type:
        "info",

      title:
        "Rewards Will Appear Here",

      body:
        "Your rewards dashboard is ready. Earnings will show once eligible activity is recorded.",
    });
  }

  /*
   * Growth Pool notices are intentionally not returned to members.
   *
   * Growth Pool is an admin/company-side accounting metric.
   */

  if (
    !access
      .perks_ready
  ) {
    notices.push({
      id:
        "access-perks-sync",

      type:
        access.sync_error
          ? "warning"
          : "info",

      title:
        access.sync_error
          ? "Access Perks Sync Pending"
          : "Access Perks Is Being Connected",

      body:
        access.sync_error
          ? "Your membership is active, but Access Perks member sync is still pending."
          : "Your membership is active. Benefits will show as active once the Access Perks member record is confirmed.",
    });
  }

  return notices;
}

/* ==========================================================================
   SUPPORT
============================================================================ */

function buildSupportPayload() {
  return {
    email:
      "support@cardleorewards.com",

    phone:
      "",

    hours:
      "Mon–Fri, 9:00 AM–6:00 PM",

    endpoint:
      "/api/contact",
  };
}

/* ==========================================================================
   PROFILE
============================================================================ */

function buildProfilePayload(
  member
) {
  const safeMember =
    sanitizeMember(
      member
    );

  return {
    entitlements: safeMember.entitlements,
    membershipType: safeMember.membershipType,
    isLifetimeFounder: safeMember.isLifetimeFounder,
    founderState: safeMember.founderState,
    founderSeatNumber: safeMember.founderSeatNumber,

    id:
      safeMember.id,

    email:
      safeMember.email,

    first_name:
      safeMember.firstName,

    last_name:
      safeMember.lastName,

    full_name:
      safeMember.fullName,

    status:
      safeMember.status,

    payment_status:
      safeMember
        .paymentStatus,

    membership_status:
      safeMember
        .membershipStatus,

    approval_status:
      safeMember
        .approvalStatus,

    tier:
      safeMember.tier,

    role:
      "member",

    access_member_identifier:
      safeMember
        .accessMemberIdentifier,

    access_member_status:
      safeMember
        .accessMemberStatus,

    access_perks_ready:
      safeMember
        .accessPerksReady,

    benefits_ready:
      safeMember
        .benefitsReady,
  };
}
/* ==========================================================================
   HANDLER
============================================================================ */

async function handler(
  req,
  res
) {
  setNoStore(
    res
  );

  res.setHeader("Vary", "Cookie, Authorization");
  res.setHeader("CDN-Cache-Control", "no-store");
  res.setHeader("Vercel-CDN-Cache-Control", "no-store");
  logRequestStart(
    req,
    {
      scope:
        "portal_rewards",
    }
  );

  if (
    req.method !==
    "GET"
  ) {
    return methodNotAllowed(
      res,
      ["GET"],
      "Method not allowed. Use GET."
    );
  }

  try {
    /* ======================================================================
       AUTH
    ====================================================================== */

    const {
      member,
      response,
    } =
      await getAuthenticatedMember(
        req,
        res
      );

    if (!member) {
      return response;
    }

    const safeMember =
      sanitizeMember(
        member
      );

    const access =
      buildAccessPayload(
        member
      );

    const memberId =
      safeMember.id;

    const limit =
      toPositiveInteger(
        req.query?.limit,
        DEFAULT_LIMIT
      );

    const queryLimit =
      Math.max(
        limit,
        DEFAULT_LIMIT
      );

    /* ======================================================================
       LOAD EVERYTHING
    ====================================================================== */

    const [dashboard, legacyHistory, memberCardState, allowanceState] = await Promise.all([
      getCanonicalDashboard(member, queryLimit),
      getLegacyHistory(member, queryLimit),
      getOptionalMemberCard(memberId),
      getOptionalAllowanceTransactions(memberId, queryLimit),
    ]);
    const rewardAccountRaw = dashboard.account;
    const historicalOpeningBalance = normalizeOpeningBalance(
      rewardAccountRaw.historicalOpeningBalance,
      memberId
    );

    const rewardTransactionRows = dashboard.recentTransactions.map(row => ({ ...row,
      transaction_type: row.transactionType, transaction_status: row.transactionStatus,
      posted_at: row.postedAt, created_at: row.createdAt, currency_code: row.currencyCode,
      reference_type: row.referenceType, reference_id: row.referenceId,
    }));
    const payoutRows = dashboard.recentPayouts;
    const paymentRows = dashboard.recentPayments;
    const cycleRows = dashboard.cycles;

    /* ======================================================================
       NORMALIZE REWARD ACCOUNT
    ====================================================================== */

    const rewardAccount =
      { ...normalizeRewardAccount(rewardAccountRaw, member),
        ledgerSource: "clr", legacyBalancesIncluded: false,
        historicalOpeningBalance,
        totalRecruitmentBonusEarned: dashboard.account.totalRecruitmentBonusEarned,
        rewardTotalsCentsByStatus: { ...dashboard.account.rewardTotalsCentsByStatus },
        payoutVerificationRequired: true };

    /* ======================================================================
       NORMALIZE REWARD TRANSACTIONS
    ====================================================================== */

    const transactions =
      sortByDateDesc(
        rewardTransactionRows.map(
          (row, index) => ({ ...mapRewardTransactionRow(row, index),
            awardStatus: row.awardStatus, ledgerSource: "clr",
            metadata: redactMetadata(row.metadata || {}) })
        ),
        [
          "postedAt",
          "createdAt",
        ]
      ).slice(
        0,
        limit
      );

    /* ======================================================================
       NORMALIZE PAYOUTS
    ====================================================================== */

    const payouts =
      sortByDateDesc(
        payoutRows.map(
          mapPayoutRow
        ),
        [
          "paidAt",
          "createdAt",
        ]
      ).slice(
        0,
        limit
      );

    /* ======================================================================
       NORMALIZE MEMBERSHIP PAYMENTS
    ====================================================================== */

    const payments =
      sortByDateDesc(
        paymentRows.map(
          (row, index) => ({ ...mapPaymentRow(row, index),
            paymentKind: row.paymentKind, billingPeriodStarts: row.billingPeriodStarts,
            refundedAmount: row.refundedAmount, ledgerSource: "clr" })
        ),
        [
          "paidAt",
          "createdAt",
        ]
      ).slice(
        0,
        limit
      );

    /* ======================================================================
       NORMALIZE MEMBERSHIP CYCLES
    ====================================================================== */

    const cycles =
      sortByDateDesc(
        cycleRows.map(
          mapCycleRow
        ),
        [
          "cycleStartDate",
          "createdAt",
        ]
      ).slice(
        0,
        limit
      );

    /* ======================================================================
       REWARD SUMMARY
    ====================================================================== */

    const summary =
      buildSummary({
        rewardAccount,
        transactions,
        payouts,
        payments,
        cycles,
        member,
        dashboard,
      });

    // Additional display fields. Available, held and paid totals continue
    // to come from verified award and settlement records.
    Object.assign(summary, {
      historicalOpeningBalance,
      historicalDirectEarnings:
        historicalOpeningBalance.directEarnings ?? null,
      historicalTeamEarnings:
        historicalOpeningBalance.teamEarnings ?? null,
      historicalTotalReferralEarnings:
        historicalOpeningBalance.totalEarnings ?? null,
    });

    /* ======================================================================
       MEMBER CARD
    ====================================================================== */

    const memberCard =
      buildMemberCardPayload(
        memberCardState
      );

    /* ======================================================================
       ALLOWANCE FUNDING
    ====================================================================== */

    const allowanceFunding =
      buildAllowanceFundingPayload({
        allowanceState,
        memberCard,
        summary,
      });

    /* ======================================================================
       NOTICES
    ====================================================================== */

    const notices =
      buildNotices({
        member,
        rewardAccount,
        access,
      });

    /* ======================================================================
       LOG

       IMPORTANT:
       Growth Pool amounts are intentionally not logged by this member route.
    ====================================================================== */

    logRequestSuccess(
      req,
      {
        scope:
          "portal_rewards",

        memberId,

        email:
          safeMember.email,

        transactionCount:
          transactions.length,

        payoutCount:
          payouts.length,

        paymentCount:
          payments.length,

        cycleCount:
          cycles.length,

        accessMemberStatus:
          access.member_status,

        accessPerksReady:
          access.perks_ready,

        memberCardDatabaseReady:
          memberCard.databaseReady,

        memberCardCreated:
          memberCard.cardCreated,

        allowanceDatabaseReady:
          allowanceFunding.databaseReady,

        fundableAllowanceCount:
          allowanceFunding
            .fundableCount,

        fundableAllowanceAmount:
          allowanceFunding
            .fundableAmount,

        memberAllowanceEarned:
          summary
            .memberAllowanceEarned,

        memberAllowancePaid:
          summary
            .memberAllowancePaid,

        memberAllowanceAvailable:
          summary
            .memberAllowanceAvailable,

        directReferralEarned:
          summary
            .totalDirectReferralEarned,

        teamReferralEarned:
          summary
            .totalOverrideEarned,

        ip:
          getClientIp(
            req
          ),
      }
    );

    /* ======================================================================
       RESPONSE
    ====================================================================== */

    return ok(
      res,
      {
        authenticated:
          true,
        entitlements: safeMember.entitlements,
        membershipType: safeMember.membershipType,
        isLifetimeFounder: safeMember.isLifetimeFounder,
        ledgerSource: "clr",
        legacyHistory,
        historicalOpeningBalance,
        founderPool: {
          awarded: summary.founderPoolAwarded,
          pending: summary.founderPoolPending,
          paid: summary.founderPoolPaid,
          payoutIntervalMonths: 3,
          projectedPayout: null,
          payoutEligible: null,
          payoutVerificationRequired: true,
        },

        /* ================================================================
           MEMBER
        ================================================================= */

        member:
          safeMember,

        profile:
          buildProfilePayload(
            member
          ),

        /* ================================================================
           ACCESS PERKS
        ================================================================= */

        access,

        accessPerks: {
          ready:
            access
              .perks_ready,

          status:
            access
              .member_status,

          member_identifier:
            access
              .member_identifier,

          synced_at:
            access
              .synced_at,

          suspended_at:
            access
              .suspended_at,

          sync_error:
            access
              .sync_error,

          portal_url:
            "/portal/benefits.html",
        },

        benefits: {
          access_perks_ready:
            access
              .perks_ready,

          benefits_ready:
            access
              .benefits_ready,

          href:
            "/portal/benefits.html",
        },

        /* ================================================================
           MEMBER CARD BRIDGE

           SAFE MEMBER-FACING DATA ONLY.

           No Lithic:
           - account holder token
           - account token
           - card token

           is returned to the browser.
        ================================================================= */

        memberCard,

        card:
          memberCard,

        /* ================================================================
           PERSONAL ALLOWANCE FUNDING
        ================================================================= */

        allowanceFunding,

        allowance: {
          earned:
            summary
              .memberAllowanceEarned,

          paid:
            summary
              .memberAllowancePaid,

          available:
            summary
              .memberAllowanceAvailable,

          availableCents:
            toCents(
              summary
                .memberAllowanceAvailable
            ),

          directEarned:
            summary
              .totalDirectReferralEarned,

          teamEarned:
            summary
              .totalOverrideEarned,

          funding:
            allowanceFunding,

          href:
            DEFAULT_CARD_PATH,

          fundEndpoint:
            "/api/cards/fund-allowance",
        },

        /* ================================================================
           REWARD ACCOUNT

           Member-facing normalized account.

           Growth Pool/company-building properties are stripped by
           normalizeRewardAccount().
        ================================================================= */

        rewardAccount,

        /* ================================================================
           REWARD ACTIVITY
        ================================================================= */

        rewards:
          transactions,

        transactions,

        payouts,

        /* ================================================================
           MEMBERSHIP HISTORY
        ================================================================= */

        membershipPayments:
          payments,

        cycles,

        /* ================================================================
           MEMBER SUMMARY

           Includes:
           - Direct rewards
           - Team rewards
           - Personal allowance
           - Reward totals
           - Counts

           Does NOT include Growth Pool.
        ================================================================= */

        summary,

        /* ================================================================
           NOTICES
        ================================================================= */

        notices,

        /* ================================================================
           SUPPORT
        ================================================================= */

        support:
          buildSupportPayload(),

        /* ================================================================
           LINKS
        ================================================================= */

        links: {
          portal:
            DEFAULT_PORTAL_PATH,

          card:
            DEFAULT_CARD_PATH,

          benefits:
            "/portal/benefits.html",

          rewards:
            "/portal/rewards.html",

          referrals:
            "/portal/referrals.html",

          memberCardApi:
            "/api/cards/member-card",

          fundAllowanceApi:
            "/api/cards/fund-allowance",
        },

        /* ================================================================
           DATABASE READINESS
        ================================================================= */

        database: {
          memberCards:
            memberCard
              .databaseReady,

          allowanceTransactions:
            allowanceFunding
              .databaseReady,
        },

        /* ================================================================
           FILTERS
        ================================================================= */

        filters: {
          limit,
        },

        /* ================================================================
           TIMEZONE
        ================================================================= */

        timezone:
          DEFAULT_TIMEZONE,

        /* ================================================================
           FETCHED AT
        ================================================================= */

        fetchedAt:
          new Date()
            .toISOString(),
      },

      "Rewards loaded successfully."
    );
  } catch (error) {
    const status = Number(error?.status);
    if ([401, 403, 503].includes(status)) {
      if (status === 401) {
        clearAuthCookies(res);
        return unauthorized(res, "Please sign in to view your rewards.");
      }
      return res.status(status).json({ ok: false, success: false,
        code: normalizeText(error.code) || "REWARDS_UNAVAILABLE",
        message: status === 403 ? "Your membership does not allow this request."
          : "Unable to verify your rewards right now. Please try again." });
    }
    logRequestError(req, { code: "PORTAL_REWARDS_FAILED" }, { scope: "portal_rewards_unexpected" });
    return serverError(res, "Something went wrong while loading member rewards.");
  }
}

return handler;
}

export default createPortalRewardsHandler();