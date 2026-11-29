// api/portal/referral-tower.js

import {
  getAuthenticatedMember as verifyAuthenticatedMember
} from "../../lib/member-entitlements.js";

import {
  getReferralOverview as loadReferralOverview,
  buildReferralUrl
} from "../../lib/referrals.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore,
} from "../../lib/responses.js";

import {
  getSessionCookieFromRequest,
  safeJsonParse,
} from "../../lib/cookies.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../../lib/logger.js";

// File 83: verified referral tower and historical opening balances.

export function createReferralTowerHandler({
  authenticate = verifyAuthenticatedMember,
  getClient = async () =>
    (await import("../../lib/supabase-admin.js")).supabaseAdmin,
  getOverview = loadReferralOverview,
  env = process.env,
} = {}) {

let supabaseAdmin;

function unavailable() {
  return Object.assign(
    new Error("Verified referral tower data is unavailable."),
    {
      status: 503,
      code: "REFERRAL_TOWER_UNAVAILABLE",
    }
  );
}

function cents(value) {
  const n = Number(value);

  if (!Number.isSafeInteger(n) || n < 0) {
    throw unavailable();
  }

  return n;
}

function recordedMoney(value) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isSafeInteger(Math.round(value * 100)) ||
    Math.abs(value * 100 - Math.round(value * 100)) > 0.000001
  ) {
    throw unavailable();
  }

  return money(value);
}

async function read(query) {
  const result = await query.abortSignal(
    AbortSignal.timeout(8000)
  );

  if (result.error) {
    throw unavailable();
  }

  return result.data;
}

async function readAll(build) {
  const rows = [];

  for (let offset = 0; offset <= 100000; offset += 500) {
    const page = await read(
      build().range(offset, offset + 499)
    );

    if (!Array.isArray(page)) {
      throw unavailable();
    }

    rows.push(...page);

    if (rows.length > 100000) {
      throw unavailable();
    }

    if (page.length < 500) {
      return rows;
    }
  }

  throw unavailable();
}

/* =========================================================
   HISTORICAL OPENING BALANCES
========================================================= */

function openingCents(value) {
  if (
    typeof value !== "number" &&
    !(typeof value === "string" && /^\d+$/.test(value))
  ) {
    throw unavailable();
  }

  return cents(value);
}

async function readHistoricalBalances() {
  try {
    const rows = await readAll(() =>
      supabaseAdmin
        .from("clr_legacy_opening_balances")
        .select(
          "signup_id,direct_cents,team_cents,total_cents,currency,reconciliation_status,source"
        )
        .order("signup_id")
    );

    const balances = new Map();

    for (const row of rows) {
      const id = normalizeText(row.signup_id);

      const direct = openingCents(row.direct_cents);
      const team = openingCents(row.team_cents);
      const total = openingCents(row.total_cents);

      if (
        !id ||
        balances.has(id) ||
        row.currency !== "usd" ||
        row.source !== "legacy_signup_records" ||
        !["pending_review", "reconciled"].includes(
          row.reconciliation_status
        ) ||
        !Number.isSafeInteger(direct + team) ||
        direct + team !== total
      ) {
        throw unavailable();
      }

      balances.set(id, {
        status: "recorded",

        historicalDirectEarnings: direct / 100,

        historicalTeamEarnings: team / 100,

        historicalTotalReferralEarnings: total / 100,

        reconciliationStatus:
          row.reconciliation_status,

        historicalOnly: true,

        payoutEligible: null,
      });
    }

    return {
      status: "available",
      balances,
    };
  } catch {
    return {
      status: "unavailable",
      balances: new Map(),
    };
  }
}

function historicalFields(history, memberId) {
  return history.balances.get(memberId) || {
    status:
      history.status === "available"
        ? "not_recorded"
        : "unavailable",

    historicalDirectEarnings: null,

    historicalTeamEarnings: null,

    historicalTotalReferralEarnings: null,

    reconciliationStatus: null,

    historicalOnly: true,

    payoutEligible: null,
  };
}

/* =========================================================
   CONSTANTS
========================================================= */

const DIRECT_REFERRAL_AMOUNT = 7;
const MAX_TOWER_FLOORS = 12;

const ACTIVE_STATUSES = new Set([
  "active",
  "approved",
  "invited"
]);

const PENDING_STATUSES = new Set([
  "pending",
  "reviewing",
  "new",
  "submitted",
]);

const SESSION_COOKIE_NAMES = [
  "cardleo_session",
  "card_leo_session",
  "member_session",
  "portal_session",
  "session",
];

/* =========================================================
   GENERAL HELPERS
========================================================= */

function isObject(value) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeKey(value) {
  return normalizeText(value).toLowerCase();
}

function money(value) {
  const num = Number(value || 0);

  return Number.isFinite(num)
    ? Number(num.toFixed(2))
    : 0;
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

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function safeBase64JsonParse(value) {
  try {
    return JSON.parse(
      Buffer.from(String(value), "base64")
        .toString("utf8")
    );
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req?.headers?.cookie || "";

  return String(header)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((acc, part) => {
      const index = part.indexOf("=");

      if (index === -1) {
        return acc;
      }

      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();

      if (key) {
        acc[key] = safeDecode(value);
      }

      return acc;
    }, {});
}

function getSessionPayload(req) {
  const directCookie =
    getSessionCookieFromRequest(req);

  if (directCookie) {
    const parsed =
      safeJsonParse(directCookie, null) ||
      safeBase64JsonParse(directCookie);

    if (isObject(parsed)) {
      return parsed;
    }
  }

  const cookies = parseCookies(req);

  for (const name of SESSION_COOKIE_NAMES) {
    const raw = cookies[name];

    if (!raw) {
      continue;
    }

    const parsed =
      safeJsonParse(raw, null) ||
      safeBase64JsonParse(raw) ||
      safeJsonParse(safeDecode(raw), null) ||
      safeBase64JsonParse(safeDecode(raw));

    if (isObject(parsed)) {
      return parsed;
    }
  }

  return null;
}

function getIdentityFromSession(session) {
  const user = isObject(session?.user)
    ? session.user
    : {};

  const member = isObject(session?.member)
    ? session.member
    : {};

  const profile = isObject(session?.profile)
    ? session.profile
    : {};

  return {
    signupId: normalizeText(
      session?.signupId ||
        session?.signup_id ||
        session?.recordId ||
        member?.id ||
        member?.signupId ||
        profile?.id ||
        user?.id
    ),

    email: normalizeKey(
      session?.email ||
        member?.email ||
        profile?.email ||
        user?.email
    ),
  };
}

/* =========================================================
   MEMBER AND REFERRAL LINK HELPERS
========================================================= */

function getDisplayName(member) {
  const fullName =
    normalizeText(member?.full_name);

  if (fullName) {
    return fullName;
  }

  return [
    member?.first_name,
    member?.last_name
  ]
    .map(normalizeText)
    .filter(Boolean)
    .join(" ");
}

function getReferralName(member) {
  return (
    getDisplayName(member) ||
    member?.email ||
    member?.id ||
    ""
  );
}

function buildReferralLink(req, member) {
  const code =
    normalizeText(member.referral_code);

  if (!code) {
    return "";
  }

  const configured = normalizeText(
    env.CARDLEO_SITE_URL ||
    env.APP_BASE_URL ||
    "https://www.cardleorewards.com"
  );

  let origin;

  try {
    const url = new URL(configured);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      throw unavailable();
    }

    origin = url.origin;
  } catch {
    throw unavailable();
  }

  return buildReferralUrl(code, {
    origin
  });
}

function buildReferralKeys(member) {
  return [
    normalizeText(member.id)
  ].filter(Boolean);
}

function isApprovedReferral(signup) {
  return ACTIVE_STATUSES.has(
    normalizeKey(signup?.status)
  );
}

function isPendingReferral(signup) {
  return PENDING_STATUSES.has(
    normalizeKey(signup?.status)
  );
}

function isReferralForMember(signup, memberKeys) {
  return memberKeys.includes(
    normalizeText(signup?.referrer_signup_id)
  );
}

/* =========================================================
   REFERRAL MAPPING
========================================================= */

function mapReferral(signup) {
  const status = normalizeKey(
    signup.accountStatus ||
    signup.status ||
    "pending"
  );

  const approved = isApprovedReferral({
    status
  });

  const pending =
    isPendingReferral({ status }) ||
    !approved;

  return {
    id: signup.recruited_signup_id,

    name:
      normalizeText(signup.full_name) ||
      [
        signup.first_name,
        signup.last_name
      ]
        .map(normalizeText)
        .filter(Boolean)
        .join(" ") ||
      "New Member",

    email: signup.email || "",

    status,

    statusLabel: titleCase(
      status || "Pending"
    ),

    approved,

    pending,

    approvalIsDisplayOnly: true,

    amount: null,

    pendingAmount: null,

    rewardAmountAvailable: false,

    rewardBasis:
      "per_verified_monthly_payment",

    joinedAt:
      safeDate(signup.created_at),
  };
}

/* =========================================================
   REFERRAL TOWER FLOORS
========================================================= */

function buildTowerFloors(referrals) {
  const sorted = [...referrals].sort((a, b) => {
    const aTime = new Date(
      a.joinedAt || 0
    ).getTime();

    const bTime = new Date(
      b.joinedAt || 0
    ).getTime();

    return aTime - bTime;
  });

  const visible = sorted.slice(
    0,
    MAX_TOWER_FLOORS
  );

  return Array.from({
    length: MAX_TOWER_FLOORS
  }).map((_, index) => {

    const referral = visible[index];

    if (!referral) {
      return {
        floor: index + 1,

        filled: false,

        state: "empty",

        label: "Open floor",

        amount: 0,
      };
    }

    return {
      floor: index + 1,

      filled: true,

      state: referral.approved
        ? "registered"
        : referral.pending
          ? "pending"
          : "closed",

      registered: true,

      earningsVerifiedForThisFloor: false,

      label: referral.name,

      amount: null,

      referral,
    };
  });
}

/* =========================================================
   CURRENT AND HISTORICAL LEADERBOARDS
========================================================= */

async function buildLeaderboard() {
  const [
    links,
    awards,
    qualified,
    history
  ] = await Promise.all([

    readAll(() =>
      supabaseAdmin
        .from("clr_referral_links")
        .select(
          "referrer_signup_id,recruited_signup_id"
        )
        .order("recruited_signup_id")
    ),

    readAll(() =>
      supabaseAdmin
        .from("clr_reward_awards")
        .select(
          "id,recipient_signup_id,award_kind,status,amount_cents,currency"
        )
        .eq("award_kind", "direct")
        .order("id")
    ),

    readAll(() =>
      supabaseAdmin
        .from("clr_recruit_qualifications")
        .select(
          "recruited_signup_id,referrer_signup_id,status"
        )
        .eq("status", "qualified")
        .order("recruited_signup_id")
    ),

    readHistoricalBalances(),
  ]);

  const groups = new Map();
  const parentByChild = new Map();

  const group = id => {
    if (!id) {
      throw unavailable();
    }

    if (!groups.has(id)) {
      groups.set(id, {
        memberId: id,

        totalReferrals: 0,

        approvedReferrals: 0,

        pendingReferrals: 0,

        earnedCents: 0,

        heldCents: 0,
      });
    }

    return groups.get(id);
  };

  /* Saved referral relationships */

  for (const link of links) {
    const sponsor = normalizeText(
      link.referrer_signup_id
    );

    const recruit = normalizeText(
      link.recruited_signup_id
    );

    if (
      !sponsor ||
      !recruit ||
      sponsor === recruit ||
      parentByChild.has(recruit)
    ) {
      throw unavailable();
    }

    parentByChild.set(
      recruit,
      sponsor
    );

    group(sponsor).totalReferrals += 1;
  }

  /* Verified recruit qualifications */

  const seenQualified = new Set();

  for (const q of qualified) {
    if (
      q.status !== "qualified" ||

      parentByChild.get(
        q.recruited_signup_id
      ) !== q.referrer_signup_id ||

      seenQualified.has(
        q.recruited_signup_id
      )
    ) {
      throw unavailable();
    }

    seenQualified.add(
      q.recruited_signup_id
    );

    group(
      q.referrer_signup_id
    ).approvedReferrals += 1;
  }

  /* Recorded financial awards */

  const seenAwards = new Set();

  for (const award of awards) {
    if (
      !award.id ||
      seenAwards.has(award.id) ||
      award.award_kind !== "direct" ||
      award.currency !== "usd" ||
      ![
        "held",
        "available",
        "reserved",
        "processing",
        "paid",
        "reversed"
      ].includes(award.status)
    ) {
      throw unavailable();
    }

    seenAwards.add(award.id);

    const amount = cents(
      award.amount_cents
    );

    if (award.status === "reversed") {
      continue;
    }

    const entry = group(
      normalizeText(
        award.recipient_signup_id
      )
    );

    entry.earnedCents = cents(
      entry.earnedCents + amount
    );

    if (award.status === "held") {
      entry.heldCents = cents(
        entry.heldCents + amount
      );
    }
  }

  /* Current leaderboard ranking */

  const ranked = [...groups.values()]
    .map(g => ({
      ...g,

      pendingReferrals: Math.max(
        0,
        g.totalReferrals -
        g.approvedReferrals
      ),
    }))
    .sort(
      (a, b) =>
        b.earnedCents - a.earnedCents ||

        b.approvedReferrals -
          a.approvedReferrals ||

        a.memberId.localeCompare(
          b.memberId
        )
    )
    .map((g, index) => ({
      ...g,

      rank: index + 1,
    }));

  const top = ranked.slice(0, 10);

  /* Historical leaderboard ranking */

  const historicalTop = [
    ...history.balances.entries()
  ]
    .filter(([, balance]) =>
      balance.historicalTotalReferralEarnings > 0
    )
    .sort(([aId, a], [bId, b]) =>
      b.historicalTotalReferralEarnings -
      a.historicalTotalReferralEarnings ||

      aId.localeCompare(bId)
    )
    .slice(0, 10);

  /* Retrieve display names for both leaderboards */

  const displayIds = [
    ...new Set([
      ...top.map(
        row => row.memberId
      ),

      ...historicalTop.map(
        ([id]) => id
      ),
    ])
  ];

  const names = displayIds.length
    ? await read(
        supabaseAdmin
          .from("signups")
          .select(
            "id,first_name,last_name,full_name"
          )
          .in("id", displayIds)
      )
    : [];

  if (!Array.isArray(names)) {
    throw unavailable();
  }

  const namesById = new Map(
    names.map(row => [
      row.id,
      getDisplayName(row)
    ])
  );

  if (
    top.some(
      row => !namesById.has(row.memberId)
    )
  ) {
    throw unavailable();
  }

  return {
    ranked,

    history,

    historicalRows: historicalTop
      .filter(
        ([id]) => namesById.has(id)
      )
      .map(([id, balance], index) => ({
        rank: index + 1,

        referralName:
          namesById.get(id) ||
          "Card Leo Member",

        ...balance,
      })),

    rows: top.map(row => ({
      ...historicalFields(
        history,
        row.memberId
      ),

      rank: row.rank,

      referralName:
        namesById.get(row.memberId) ||
        "Card Leo Member",

      totalReferrals:
        row.totalReferrals,

      approvedReferrals:
        row.approvedReferrals,

      pendingReferrals:
        row.pendingReferrals,

      earnedAmount:
        row.earnedCents / 100,

      pendingAmount:
        row.heldCents / 100,

      earningsIncludeHeldAwards: true,

      payoutEligible: null,

      qualificationCountsAreDisplayOnly: true,
    })),
  };
}

/* =========================================================
   MEMBER LOOKUP
========================================================= */

async function getMember(identity) {
  if (!identity.signupId) {
    return {
      data: null,
      error: null
    };
  }

  return supabaseAdmin
    .from("signups")
    .select("*")
    .eq("id", identity.signupId)
    .maybeSingle();
}

/* =========================================================
   VERIFIED REFERRAL OVERVIEW
========================================================= */

async function getReferralSignups(
  member,
  entitlement
) {
  const data = await getOverview({
    memberId: member.id
  });

  if (
    data?.memberId !== member.id ||

    data.canRecruit !== true ||

    data.membershipType !==
      entitlement.membershipType ||

    !Array.isArray(data.referrals) ||

    data.recruitmentBonus?.memberId !==
      member.id ||

    normalizeText(
      data.referralCode
    ).toLowerCase() !==

    normalizeText(
      member.referral_code
    ).toLowerCase()
  ) {
    throw unavailable();
  }

  const seen = new Set();

  const parents = new Set(
    data.referrals
      .filter(
        r => r.relationship === "direct"
      )
      .map(
        r => r.recruited_signup_id
      )
  );

  for (const row of data.referrals) {
    const child = normalizeText(
      row.recruited_signup_id
    );

    if (
      !child ||

      child === member.id ||

      seen.has(child) ||

      !["direct", "team"].includes(
        row.relationship
      ) ||

      (
        row.relationship === "direct" &&
        row.referrer_signup_id !== member.id
      ) ||

      (
        row.relationship === "team" &&
        (
          !parents.has(
            row.referrer_signup_id
          ) ||

          row.second_level_referrer_signup_id !==
            member.id
        )
      )
    ) {
      throw unavailable();
    }

    seen.add(child);
  }

  recordedMoney(
    data.summary?.directEarnings
  );

  recordedMoney(
    data.summary?.teamEarnings
  );

  recordedMoney(
    data.summary?.totalRecruitmentBonusEarned
  );

  return data;
}

/* =========================================================
   API HANDLER
========================================================= */

async function handler(req, res) {
  setNoStore(res);

  res.setHeader(
    "Vary",
    "Cookie, Authorization"
  );

  res.setHeader(
    "CDN-Cache-Control",
    "no-store"
  );

  res.setHeader(
    "Vercel-CDN-Cache-Control",
    "no-store"
  );

  logRequestStart(req, {
    scope: "portal_referral_tower",
  });

  if (req.method !== "GET") {
    return methodNotAllowed(
      res,
      ["GET"],
      "Method not allowed. Use GET."
    );
  }

  try {

    /* Verify the authenticated member. */

    const context = await authenticate(req);

    const e = context?.entitlements;

    if (
      !context?.member?.id ||

      !isObject(e) ||

      !["regular", "founder"].includes(
        e.membershipType
      ) ||

      [
        "canAccessPortal",
        "canRecruit",
        "membershipActive",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some(
        k => typeof e[k] !== "boolean"
      )
    ) {
      throw unavailable();
    }

    /* Enforce membership entitlements. */

    if (
      !e.canAccessPortal ||

      !e.canRecruit ||

      !e.membershipActive ||

      (
        e.membershipType === "founder" &&
        !e.isLifetimeFounder
      )
    ) {
      const founder =
        e.membershipType === "founder";

      const requiresPayment =
        !founder &&
        e.canAccessPortal &&
        e.requiresMonthlyPayment &&
        !e.membershipActive;

      return forbidden(
        res,
        "Your membership does not currently allow referral tower access.",
        {
          authenticated: true,

          requiresPayment,

          requires_payment:
            requiresPayment,

          teamRelationshipsPreserved: true,

          redirectTo: founder
            ? "/founders.html"
            : "/signup.html?status=payment_required",
        }
      );
    }

    /* Initialize database access. */

    supabaseAdmin ||= await getClient();

    const {
      data: row,
      error,
    } = await getMember({
      signupId: context.member.id,
    });

    if (
      error ||
      row?.id !== context.member.id
    ) {
      throw unavailable();
    }

    /* Verify membership consistency. */

    for (const field of [
      "status",
      "payment_status",
      "membership_status",
    ]) {
      if (
        normalizeKey(row[field]) !==

        normalizeKey(
          context.member[field]
        )
      ) {
        throw unavailable();
      }
    }

    const member = {
      ...row
    };

    /* Founder lifetime membership. */

    if (e.membershipType === "founder") {
      member.state = e.founderState;

      member.status = "active";

      member.payment_status = "paid";

      member.membership_status = "active";
    }

    /* Retrieve referral and leaderboard data. */

    const [
      overview,
      board
    ] = await Promise.all([
      getReferralSignups(member, e),

      buildLeaderboard(),
    ]);

    const memberKeys =
      buildReferralKeys(member);

    const referrals = overview.referrals
      .filter(r =>
        isReferralForMember(
          r,
          memberKeys
        )
      )
      .map(mapReferral);

    const approvedReferrals =
      referrals.filter(
        r => r.approved
      ).length;

    const pendingReferrals =
      referrals.filter(
        r => r.pending
      ).length;

    const earnedAmount = recordedMoney(
      overview.summary.directEarnings
    );

    const ownRank = board.ranked.find(
      r => r.memberId === member.id
    );

    // Concurrent accounting changes require
    // a consistent accounting snapshot.

    if (
      (ownRank?.earnedCents || 0) !==
      Math.round(earnedAmount * 100)
    ) {
      throw unavailable();
    }

    const pendingAmount =
      (ownRank?.heldCents || 0) / 100;

    /* Recruitment milestone calculations. */

    const qualified =
      overview.recruitmentBonus
        .qualifyingPersonalRecruits;

    if (
      qualified !== null &&

      (
        !Number.isSafeInteger(qualified) ||
        qualified < 0
      )
    ) {
      throw unavailable();
    }

    const nextMilestone =
      qualified === null
        ? null
        : (Math.floor(qualified / 10) + 1) * 10;

    const referralLink =
      buildReferralLink(req, member);

    /* Construct the API response. */

    const payload = {
      authenticated: true,

      entitlements: {
        ...e,

        payoutEligible: null,

        requiresPayoutChecks: true,
      },

      membershipType:
        e.membershipType,

      isLifetimeFounder:
        e.isLifetimeFounder,

      teamRelationshipsPreserved: true,

      referralLinkReady:
        Boolean(referralLink),

      member: {
        id: member.id,

        name:
          getDisplayName(member) ||
          "Card Leo Member",

        email: member.email,

        status:
          member.status ||
          "member",

        referralName:
          getReferralName(member),

        referralLink,

        referralCode:
          member.referral_code || "",

        membershipType:
          e.membershipType,

        isLifetimeFounder:
          e.isLifetimeFounder,

        founderState:
          e.founderState,

        founderSeatNumber:
          e.founderSeatNumber,

        monthlyFeeAmount:
          e.membershipType === "founder"
            ? 0
            : 20,

        activationFeeAmount:
          e.membershipType === "founder"
            ? 0
            : 25,
      },

      summary: {
        amountPerApprovedReferral:
          DIRECT_REFERRAL_AMOUNT,

        rewardBasis:
          "per_verified_monthly_payment",

        approvalIsDisplayOnly: true,

        totalReferrals:
          referrals.length,

        approvedReferrals,

        pendingReferrals,

        earnedAmount,

        pendingAmount,

        /* Historical opening balances. */

        historicalOpeningBalance:
          overview.summary
            .historicalOpeningBalance ?? null,

        historicalDirectEarnings:
          overview.summary
            .historicalDirectEarnings ?? null,

        historicalTeamEarnings:
          overview.summary
            .historicalTeamEarnings ?? null,

        historicalTotalReferralEarnings:
          overview.summary
            .historicalTotalReferralEarnings ?? null,

        /* Recorded referral rewards. */

        teamEarnings: recordedMoney(
          overview.summary.teamEarnings
        ),

        totalRecruitmentBonusEarned:
          recordedMoney(
            overview.summary
              .totalRecruitmentBonusEarned
          ),

        qualifyingPersonalRecruits:
          qualified,

        bonusPerMilestone: 100,

        towerLevel: Math.min(
          referrals.length,
          MAX_TOWER_FLOORS
        ),

        maxTowerFloors:
          MAX_TOWER_FLOORS,

        nextMilestone,

        referralsUntilNextMilestone:
          nextMilestone === null
            ? null
            : nextMilestone - qualified,

        leaderboardRank:
          ownRank?.rank || null,

        earningsIncludeHeldAwards: true,

        payoutEligible: null,

        payoutVerificationRequired: true,
      },

      recruitmentBonus:
        overview.recruitmentBonus,

      tower: {
        lionsAsset:
          "/assets/cardleo-lions-white-gold.png",

        floors:
          buildTowerFloors(referrals),
      },

      referrals,

      leaderboard:
        board.rows,

      leaderboardBasis:
        "recorded_direct_referral_awards",

      historicalLeaderboard:
        board.historicalRows,

      historicalLeaderboardStatus:
        board.history.status,

      historicalLeaderboardBasis:
        "legacy_opening_balance_total",

      fetchedAt:
        new Date().toISOString(),
    };

    logRequestSuccess(req, {
      scope: "portal_referral_tower",

      memberId: member.id,

      totalReferrals:
        referrals.length,

      earnedAmount,
    });

    return ok(
      res,
      payload,
      "Referral tower loaded successfully."
    );

  } catch (error) {
    const status = Number(error?.status);

    if ([401, 403, 503].includes(status)) {
      if (status === 401) {
        return unauthorized(
          res,
          "Please sign in to view your referral tower."
        );
      }

      return res.status(status).json({
        ok: false,

        success: false,

        code:
          normalizeText(error.code) ||
          "REFERRAL_TOWER_UNAVAILABLE",

        message:
          status === 403
            ? "Your membership does not allow this request."
            : "Unable to verify your referral tower right now. Please try again.",
      });
    }

    logRequestError(
      req,
      {
        code: "REFERRAL_TOWER_FAILED"
      },
      {
        scope: "portal_referral_tower_unexpected"
      }
    );

    return serverError(
      res,
      "Failed to load referral tower."
    );
  }
}

return handler;

}

export default createReferralTowerHandler();