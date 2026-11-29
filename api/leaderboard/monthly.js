// api/leaderboard/monthly.js
// File 84 — authenticated, read-only referral leaderboard.

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  setNoStore,
  sendJson,
} from "../../lib/responses.js";

/* =========================================================
   PROGRAM CONSTANTS
========================================================= */

const DIRECT_REFERRAL_REWARD = 7;

const TEAM_REFERRAL_REWARD = 1;

const GROWTH_POOL_REWARD = 2;

const AWARD_STATUSES = new Set([
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
]);

/* =========================================================
   ERROR HANDLING
========================================================= */

function unavailable() {
  return Object.assign(
    new Error("Leaderboard records are unavailable."),
    {
      status: 503,
      code: "LEADERBOARD_UNAVAILABLE",
    }
  );
}

/* =========================================================
   GENERAL HELPERS
========================================================= */

function cents(value) {
  if (
    typeof value !== "number" &&
    !(typeof value === "string" && /^\d+$/.test(value))
  ) {
    throw unavailable();
  }

  const n = Number(value);

  if (!Number.isSafeInteger(n) || n < 0) {
    throw unavailable();
  }

  return n;
}

function nameOf(row) {
  return (
    String(row.full_name || "").trim() ||
    [row.first_name, row.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    "Card Leo Member"
  );
}

/* =========================================================
   PAGINATED DATABASE READER
========================================================= */

async function readAll(build) {
  const rows = [];

  for (
    let offset = 0;
    offset <= 100000;
    offset += 500
  ) {
    const result = await build()
      .range(offset, offset + 499)
      .abortSignal(AbortSignal.timeout(8000));

    if (
      result.error ||
      !Array.isArray(result.data)
    ) {
      throw unavailable();
    }

    rows.push(...result.data);

    if (rows.length > 100000) {
      throw unavailable();
    }

    if (result.data.length < 500) {
      return rows;
    }
  }

  throw unavailable();
}

/* =========================================================
   HISTORICAL OPENING BALANCES
========================================================= */

async function readHistory(client) {
  try {
    const rows = await readAll(() =>
      client
        .from("clr_legacy_opening_balances")
        .select(
          "signup_id,direct_cents,team_cents,total_cents,currency,reconciliation_status,source"
        )
        .order("signup_id")
    );

    const balances = new Map();

    for (const row of rows) {
      const direct = cents(row.direct_cents);

      const team = cents(row.team_cents);

      const total = cents(row.total_cents);

      if (
        !row.signup_id ||
        balances.has(row.signup_id) ||
        row.currency !== "usd" ||
        row.source !== "legacy_signup_records" ||
        ![
          "pending_review",
          "reconciled",
        ].includes(row.reconciliation_status) ||
        cents(direct + team) !== total
      ) {
        throw unavailable();
      }

      balances.set(row.signup_id, {
        historicalDirectEarnings:
          direct / 100,

        historicalTeamEarnings:
          team / 100,

        historicalTotalReferralEarnings:
          total / 100,

        reconciliationStatus:
          row.reconciliation_status,

        historicalStatus:
          "recorded",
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

function historicalFields(history, id) {
  return {
    historicalOnly: true,

    ...(
      history.balances.get(id) || {
        historicalDirectEarnings: null,

        historicalTeamEarnings: null,

        historicalTotalReferralEarnings: null,

        reconciliationStatus: null,

        historicalStatus:
          history.status === "available"
            ? "not_recorded"
            : "unavailable",
      }
    ),
  };
}

/* =========================================================
   LOAD LEADERBOARD DATABASE RECORDS
========================================================= */

async function loadLeaderboard(client) {
  const [
    members,
    links,
    qualifications,
    awards,
    history,
  ] = await Promise.all([

    readAll(() =>
      client
        .from("signups")
        .select(
          "id,first_name,last_name,full_name,status,payment_status,membership_status"
        )
        .order("id")
    ),

    readAll(() =>
      client
        .from("clr_referral_links")
        .select(
          "referrer_signup_id,recruited_signup_id"
        )
        .order("recruited_signup_id")
    ),

    readAll(() =>
      client
        .from("clr_recruit_qualifications")
        .select(
          "referrer_signup_id,recruited_signup_id,status"
        )
        .eq("status", "qualified")
        .order("recruited_signup_id")
    ),

    readAll(() =>
      client
        .from("clr_reward_awards")
        .select(
          "id,recipient_signup_id,award_kind,status,currency,amount_cents"
        )
        .in("award_kind", [
          "direct",
          "second_level",
        ])
        .order("id")
    ),

    readHistory(client),
  ]);

  /* =======================================================
     MEMBER DIRECTORY
  ======================================================= */

  const membersById = new Map();

  const groups = new Map();

  for (const member of members) {
    if (
      !member.id ||
      membersById.has(member.id)
    ) {
      throw unavailable();
    }

    membersById.set(
      member.id,
      member
    );
  }

  function group(id) {
    if (!membersById.has(id)) {
      throw unavailable();
    }

    if (!groups.has(id)) {
      groups.set(id, {
        id,

        direct: 0,

        team: 0,

        qualifiedDirect: 0,

        qualifiedTeam: 0,

        directCents: 0,

        teamCents: 0,
      });
    }

    return groups.get(id);
  }

  /* =======================================================
     INCLUDE EXISTING ACTIVE MEMBERS
  ======================================================= */

  for (const member of members) {
    if (
      ["active", "approved"].includes(
        member.status
      ) ||
      member.membership_status === "active"
    ) {
      group(member.id);
    }
  }

  /* Include members with saved historical earnings. */

  for (const id of history.balances.keys()) {
    group(id);
  }

  /* =======================================================
     DIRECT REFERRAL RELATIONSHIPS
  ======================================================= */

  const parents = new Map();

  for (const link of links) {
    const sponsor =
      link.referrer_signup_id;

    const recruit =
      link.recruited_signup_id;

    if (
      !membersById.has(recruit) ||
      sponsor === recruit ||
      parents.has(recruit)
    ) {
      throw unavailable();
    }

    parents.set(
      recruit,
      sponsor
    );

    group(sponsor).direct += 1;
  }

  /* =======================================================
     SECOND-LEVEL REFERRAL RELATIONSHIPS
  ======================================================= */

  for (const [recruit, sponsor] of parents) {
    const grandparent =
      parents.get(sponsor);

    if (grandparent) {
      if (grandparent === recruit) {
        throw unavailable();
      }

      group(grandparent).team += 1;
    }
  }

  /* =======================================================
     VERIFIED RECRUIT QUALIFICATIONS
  ======================================================= */

  const qualified = new Set();

  for (const row of qualifications) {
    const {
      recruited_signup_id: recruit,
      referrer_signup_id: sponsor,
    } = row;

    if (
      row.status !== "qualified" ||

      parents.get(recruit) !== sponsor ||

      qualified.has(recruit)
    ) {
      throw unavailable();
    }

    qualified.add(recruit);

    group(sponsor).qualifiedDirect += 1;

    const grandparent =
      parents.get(sponsor);

    if (grandparent) {
      group(grandparent).qualifiedTeam += 1;
    }
  }

  /* =======================================================
     CURRENT VERIFIED REWARD AWARDS
  ======================================================= */

  const seen = new Set();

  for (const award of awards) {
    if (
      !award.id ||

      seen.has(award.id) ||

      award.currency !== "usd" ||

      !AWARD_STATUSES.has(award.status) ||

      ![
        "direct",
        "second_level",
      ].includes(award.award_kind)
    ) {
      throw unavailable();
    }

    const amount =
      cents(award.amount_cents);

    const expectedAmount =
      award.award_kind === "direct"
        ? 700
        : 100;

    if (amount !== expectedAmount) {
      throw unavailable();
    }

    seen.add(award.id);

    if (award.status === "reversed") {
      continue;
    }

    const entry = group(
      award.recipient_signup_id
    );

    const field =
      award.award_kind === "direct"
        ? "directCents"
        : "teamCents";

    entry[field] = cents(
      entry[field] + amount
    );
  }

  /* =======================================================
     CONSTRUCT LEADERBOARD ROWS
  ======================================================= */

  const rows = [...groups.values()]
    .map(entry => {
      const member =
        membersById.get(entry.id);

      const name =
        nameOf(member);

      const total = cents(
        entry.directCents +
        entry.teamCents
      ) / 100;

      const approved =
        entry.qualifiedDirect +
        entry.qualifiedTeam;

      return {
        id: entry.id,

        member_id:
          entry.id,

        name,

        referralName:
          name,

        memberName:
          name,

        member_name:
          name,

        full_name:
          name,

        initials: name
          .split(/\s+/)
          .slice(0, 2)
          .map(part => part[0])
          .join("")
          .toUpperCase(),

        /* Referral relationships */

        directReferrals:
          entry.direct,

        direct_referrals:
          entry.direct,

        teamReferrals:
          entry.team,

        team_referrals:
          entry.team,

        totalReferrals:
          entry.direct +
          entry.team,

        /* Verified qualification counts */

        approvedReferrals:
          approved,

        approved_referrals:
          approved,

        approvedDirectReferrals:
          entry.qualifiedDirect,

        approved_direct_referrals:
          entry.qualifiedDirect,

        approvedTeamReferrals:
          entry.qualifiedTeam,

        approved_team_referrals:
          entry.qualifiedTeam,

        pendingReferrals: Math.max(
          0,
          entry.direct +
          entry.team -
          approved
        ),

        /* Current recorded earnings */

        directEarnings:
          entry.directCents / 100,

        direct_earnings:
          entry.directCents / 100,

        teamEarnings:
          entry.teamCents / 100,

        team_earnings:
          entry.teamCents / 100,

        earnedAmount:
          total,

        earned_amount:
          total,

        totalEarned:
          total,

        total_earned:
          total,

        /* Growth pool accounting is handled separately. */

        growthPoolCredit:
          null,

        growth_pool_credit:
          null,

        /* Historical earnings */

        ...historicalFields(
          history,
          entry.id
        ),

        earningsIncludeHeldAwards:
          true,

        payoutEligible:
          null,
      };
    });

  return {
    rows,
    history,
  };
}

/* =========================================================
   FINANCIAL SUMMARY TOTALS
========================================================= */

function totals(rows, field) {
  return rows.reduce(
    (sum, row) =>
      cents(
        sum + Math.round(row[field] * 100)
      ),
    0
  ) / 100;
}

/* =========================================================
   REQUEST LIMIT VALIDATION
========================================================= */

function parseLimit(value) {
  if (value === undefined) {
    return 50;
  }

  if (
    typeof value !== "string" &&
    typeof value !== "number"
  ) {
    return null;
  }

  if (!/^\d+$/.test(String(value))) {
    return null;
  }

  const n = Number(value);

  return (
    Number.isSafeInteger(n) &&
    n >= 1 &&
    n <= 100
  )
    ? n
    : null;
}

/* =========================================================
   LEADERBOARD API HANDLER
========================================================= */

export function createMonthlyLeaderboardHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  now = () => new Date(),
} = {}) {

  return async function handler(req, res) {

    /* Prevent caching of member data. */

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

    /* Only allow GET requests. */

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",
        "GET"
      );

      return sendJson(res, 405, {
        ok: false,

        success: false,

        message:
          "Method not allowed. Use GET.",
      });
    }

    try {

      /* ===================================================
         AUTHENTICATION
      =================================================== */

      const context =
        await authenticate(req);

      if (!context?.member?.id) {
        return sendJson(res, 401, {
          ok: false,

          success: false,

          message:
            "Please sign in.",
        });
      }

      if (
        context.entitlements?.canAccessPortal !== true
      ) {
        return sendJson(res, 403, {
          ok: false,

          success: false,

          message:
            "Portal access is unavailable.",
        });
      }

      /* ===================================================
         REQUEST PARAMETERS
      =================================================== */

      const limit = parseLimit(
        req.query?.limit ??
        req.query?.per_page
      );

      const includeZero =
        String(
          req.query?.include_zero ?? "true"
        ).toLowerCase() !== "false";

      if (limit === null) {
        return sendJson(res, 400, {
          ok: false,

          success: false,

          message:
            "Limit must be an integer from 1 to 100.",
        });
      }

      /* ===================================================
         LOAD LEADERBOARD
      =================================================== */

      const {
        rows,
        history,
      } = await loadLeaderboard(
        await getClient()
      );

      /* ===================================================
         CURRENT VERIFIED LEADERBOARD
      =================================================== */

      const ranked = rows
        .filter(
          row =>
            includeZero ||
            row.totalEarned > 0
        )
        .sort(
          (a, b) =>
            b.totalEarned -
            a.totalEarned ||

            b.approvedReferrals -
            a.approvedReferrals ||

            a.id.localeCompare(b.id)
        )
        .map((row, index) => ({
          ...row,

          rank: index + 1,
        }));

      /* ===================================================
         HISTORICAL EARNINGS LEADERBOARD
      =================================================== */

      const historicalLeaderboard = rows
        .filter(
          row =>
            row.historicalTotalReferralEarnings > 0
        )
        .sort(
          (a, b) =>
            b.historicalTotalReferralEarnings -
            a.historicalTotalReferralEarnings ||

            a.id.localeCompare(b.id)
        )
        .slice(0, limit)
        .map((row, index) => ({
          rank: index + 1,

          name:
            row.name,

          referralName:
            row.referralName,

          ...historicalFields(
            history,
            row.id
          ),

          payoutEligible:
            null,
        }));

      /* ===================================================
         LEADERBOARD TOTALS
      =================================================== */

      const visible =
        ranked.slice(0, limit);

      const direct =
        totals(
          ranked,
          "directEarnings"
        );

      const team =
        totals(
          ranked,
          "teamEarnings"
        );

      const total =
        totals(
          ranked,
          "totalEarned"
        );

      const date =
        now();

      /* ===================================================
         SUCCESS RESPONSE
      =================================================== */

      return sendJson(res, 200, {
        ok: true,

        success: true,

        authenticated: true,

        message:
          "Referral leaderboard loaded.",

        month_key:
          date.toISOString().slice(0, 7),

        month_label:
          new Intl.DateTimeFormat(
            "en-US",
            {
              month: "long",

              year: "numeric",

              timeZone: "UTC",
            }
          ).format(date),

        earningsPeriod:
          "lifetime",

        leaderboardBasis:
          "recorded_direct_and_second_level_awards",

        historicalLeaderboardBasis:
          "legacy_opening_balance_total",

        historicalLeaderboardStatus:
          history.status,

        historicalLeaderboard,

        /* =================================================
           PROGRAM REWARD RULES
        ================================================= */

        reward_rules: {
          direct_referral_label:
            "Member A referred Member B",

          direct_referral_amount:
            DIRECT_REFERRAL_REWARD,

          team_referral_label:
            "Member B referred Member C",

          team_referral_amount:
            TEAM_REFERRAL_REWARD,

          growth_pool_amount:
            GROWTH_POOL_REWARD,

          leaderboard_total_formula:
            "Sum of recorded direct and second-level awards",
        },

        /* =================================================
           LEADERBOARD SUMMARY
        ================================================= */

        summary: {
          totalMembers:
            rows.length,

          total_members:
            rows.length,

          totalLeaderboardMembers:
            ranked.length,

          total_leaderboard_members:
            ranked.length,

          totalDirectEarnings:
            direct,

          total_direct_earnings:
            direct,

          totalTeamEarnings:
            team,

          total_team_earnings:
            team,

          totalGrowthPoolCredit:
            null,

          total_growth_pool_credit:
            null,

          totalLeaderboardEarnings:
            total,

          total_leaderboard_earnings:
            total,
        },

        /* Existing response aliases preserved. */

        leaderboard:
          visible,

        rows:
          visible,

        members:
          visible,

        topEarners:
          visible,

        top_earners:
          visible,
      });

    } catch (error) {

      /* ===================================================
         SAFE ERROR RESPONSE
      =================================================== */

      const status = [
        401,
        403,
        503,
      ].includes(error?.status)
        ? error.status
        : 503;

      return sendJson(res, status, {
        ok: false,

        success: false,

        message:
          status === 401
            ? "Please sign in."
            : status === 403
              ? "Portal access is unavailable."
              : "Unable to load the leaderboard right now. Please try again.",
      });
    }
  };
}

/* =========================================================
   DEFAULT VERCEL EXPORT
========================================================= */

export default createMonthlyLeaderboardHandler();