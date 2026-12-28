/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 84 — api/leaderboard/monthly.js
 * ============================================================================
 *
 * PRIVATE MEMBER REFERRAL LEADERBOARD
 *
 * GET /api/leaderboard/monthly
 *
 * PRIVACY:
 * - Authenticated members only.
 * - Direct referrals only.
 * - Second-level team referrals only.
 * - No company-wide leaderboard.
 * - No unrelated member names.
 * - No unrelated earnings.
 * - No unrelated historical balances.
 * - No sponsor visibility.
 * - No third-level member visibility.
 *
 * FINANCIAL:
 * - $7 direct referral rewards.
 * - $1 second-level referral rewards.
 * - $2 company-building pool allocation.
 * - Verified financial records only.
 * - Reversed rewards excluded.
 *
 * This endpoint is read-only.
 * It does not issue rewards, approve payments,
 * change memberships or execute payouts.
 * ============================================================================
 */

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  setNoStore,
  sendJson,
} from "../../lib/responses.js";


/* ============================================================================
   PROGRAM CONSTANTS
============================================================================ */

const DIRECT_REFERRAL_REWARD = 7;

const TEAM_REFERRAL_REWARD = 1;

const GROWTH_POOL_REWARD = 2;

const DIRECT_REWARD_CENTS = 700;

const TEAM_REWARD_CENTS = 100;

const DEFAULT_LIMIT = 50;

const MAX_LIMIT = 100;

const QUERY_BATCH_SIZE = 50;

const PAGE_SIZE = 500;

const MAX_RECORDS = 100000;

const REQUEST_TIMEOUT_MS = 8000;

const LEADERBOARD_SCOPE =
  "private_two_level_network";

const AWARD_STATUSES = new Set([
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
]);


/* ============================================================================
   GENERAL HELPERS
============================================================================ */

function text(value) {
  return String(value ?? "").trim();
}

function unavailable() {
  return Object.assign(
    new Error(
      "Leaderboard records are unavailable."
    ),
    {
      status: 503,
      code: "LEADERBOARD_UNAVAILABLE",
    }
  );
}


/* ============================================================================
   MONEY VALIDATION

   Financial values are stored as integer USD cents.
============================================================================ */

function cents(value) {
  if (
    typeof value !== "number" &&
    !(
      typeof value === "string" &&
      /^\d+$/.test(value)
    )
  ) {
    throw unavailable();
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw unavailable();
  }

  return number;
}


/* ============================================================================
   MEMBER DISPLAY NAME
============================================================================ */

function nameOf(row) {
  return (
    text(row.full_name) ||

    [
      text(row.first_name),
      text(row.last_name),
    ]
      .filter(Boolean)
      .join(" ")
      .trim() ||

    "Card Leo Member"
  );
}


/* ============================================================================
   MEMBER INITIALS
============================================================================ */

function initialsOf(name) {
  return text(name)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(
      part => part[0]
    )
    .join("")
    .toUpperCase();
}


/* ============================================================================
   DATABASE PAGINATION
============================================================================ */

async function readAll(build) {
  const rows = [];

  for (
    let offset = 0;
    offset <= MAX_RECORDS;
    offset += PAGE_SIZE
  ) {
    const result = await build()
      .range(
        offset,
        offset + PAGE_SIZE - 1
      )
      .abortSignal(
        AbortSignal.timeout(
          REQUEST_TIMEOUT_MS
        )
      );

    if (
      result.error ||
      !Array.isArray(result.data)
    ) {
      throw unavailable();
    }

    rows.push(...result.data);

    if (rows.length > MAX_RECORDS) {
      throw unavailable();
    }

    if (result.data.length < PAGE_SIZE) {
      return rows;
    }
  }

  throw unavailable();
}


/* ============================================================================
   PRIVATE BATCHED DATABASE QUERIES

   All member-specific queries use server-verified member IDs.
============================================================================ */

async function readForMembers(
  memberIds,
  build
) {
  const ids = [
    ...new Set(memberIds),
  ].filter(Boolean);

  if (!ids.length) {
    return [];
  }

  const results = [];

  for (
    let index = 0;
    index < ids.length;
    index += QUERY_BATCH_SIZE
  ) {
    const batch = ids.slice(
      index,
      index + QUERY_BATCH_SIZE
    );

    const rows = await readAll(
      () => build(batch)
    );

    results.push(...rows);

    if (results.length > MAX_RECORDS) {
      throw unavailable();
    }
  }

  return results;
}


/* ============================================================================
   REFERRAL RELATIONSHIP QUERIES
============================================================================ */

async function readReferralLinks(
  client,
  sponsorIds
) {
  return readForMembers(
    sponsorIds,

    batch =>
      client
        .from("clr_referral_links")
        .select(
          "referrer_signup_id," +
          "recruited_signup_id"
        )
        .in(
          "referrer_signup_id",
          batch
        )
        .order(
          "recruited_signup_id"
        )
  );
}


/* ============================================================================
   PRIVATE REFERRAL NETWORK

   Example:

   Member A refers Member B.
   Member B refers Member C.
   Member C refers Member D.

   Member A can see B and C.
   Member B can see C and D.
   Member C can see D.
   Member D sees an empty leaderboard.

   The authenticated member ID is determined exclusively
   by the server-side authentication process.
============================================================================ */

async function resolvePrivateNetwork(
  client,
  authenticatedMemberId
) {
  const viewerId = text(
    authenticatedMemberId
  );

  if (!viewerId) {
    throw unavailable();
  }

  const directIds = new Set();

  const teamIds = new Set();

  const allowedIds = new Set();

  const relationships = new Map();


  /* ------------------------------------------------------------------------
     IDENTIFY THE AUTHENTICATED MEMBER'S SPONSOR
  ------------------------------------------------------------------------ */

  const sponsorResult = await client
    .from("clr_referral_links")
    .select(
      "referrer_signup_id"
    )
    .eq(
      "recruited_signup_id",
      viewerId
    )
    .limit(2)
    .abortSignal(
      AbortSignal.timeout(
        REQUEST_TIMEOUT_MS
      )
    );

  if (
    sponsorResult.error ||
    !Array.isArray(sponsorResult.data) ||
    sponsorResult.data.length > 1
  ) {
    throw unavailable();
  }

  const viewerSponsorId = text(
    sponsorResult.data[0]?.referrer_signup_id
  );

  if (viewerSponsorId === viewerId) {
    throw unavailable();
  }


  /* ------------------------------------------------------------------------
     LEVEL ONE — DIRECT REFERRALS
  ------------------------------------------------------------------------ */

  const directLinks = await readReferralLinks(
    client,
    [viewerId]
  );

  for (const link of directLinks) {
    const sponsorId = text(
      link.referrer_signup_id
    );

    const recruitId = text(
      link.recruited_signup_id
    );

    if (
      !sponsorId ||
      !recruitId ||
      sponsorId !== viewerId ||
      recruitId === viewerId ||
      recruitId === viewerSponsorId ||
      directIds.has(recruitId)
    ) {
      throw unavailable();
    }

    directIds.add(recruitId);

    allowedIds.add(recruitId);

    relationships.set(
      recruitId,
      "direct"
    );
  }


  /* ------------------------------------------------------------------------
     LEVEL TWO — TEAM REFERRALS
  ------------------------------------------------------------------------ */

  const teamLinks = await readReferralLinks(
    client,
    [...directIds]
  );

  for (const link of teamLinks) {
    const sponsorId = text(
      link.referrer_signup_id
    );

    const recruitId = text(
      link.recruited_signup_id
    );

    if (
      !sponsorId ||
      !recruitId ||
      !directIds.has(sponsorId) ||
      recruitId === viewerId ||
      recruitId === viewerSponsorId ||
      recruitId === sponsorId ||
      directIds.has(recruitId) ||
      teamIds.has(recruitId)
    ) {
      throw unavailable();
    }

    teamIds.add(recruitId);

    allowedIds.add(recruitId);

    relationships.set(
      recruitId,
      "team"
    );
  }


  /* ------------------------------------------------------------------------
     FINAL PRIVACY VALIDATION
  ------------------------------------------------------------------------ */

  allowedIds.delete(viewerId);

  if (viewerSponsorId) {
    allowedIds.delete(
      viewerSponsorId
    );
  }

  return {
    viewerId,

    directIds,

    teamIds,

    allowedIds,

    relationships,

    directCount:
      directIds.size,

    teamCount:
      teamIds.size,

    totalCount:
      allowedIds.size,
  };
}


/* ============================================================================
   PRIVATE HISTORICAL REFERRAL EARNINGS

   Only authorized network members are queried.
============================================================================ */

async function readHistory(
  client,
  allowedIds
) {
  try {
    const allowed = new Set(
      allowedIds
    );

    const rows = await readForMembers(
      [...allowed],

      batch =>
        client
          .from(
            "clr_legacy_opening_balances"
          )
          .select(
            "signup_id," +
            "direct_cents," +
            "team_cents," +
            "total_cents," +
            "currency," +
            "reconciliation_status," +
            "source"
          )
          .in(
            "signup_id",
            batch
          )
          .order("signup_id")
    );

    const balances = new Map();

    for (const row of rows) {
      const memberId = text(
        row.signup_id
      );

      const direct = cents(
        row.direct_cents
      );

      const team = cents(
        row.team_cents
      );

      const total = cents(
        row.total_cents
      );

      if (
        !memberId ||
        !allowed.has(memberId) ||
        balances.has(memberId) ||
        row.currency !== "usd" ||
        row.source !==
          "legacy_signup_records" ||
        ![
          "pending_review",
          "reconciled",
        ].includes(
          row.reconciliation_status
        ) ||
        cents(direct + team) !== total
      ) {
        throw unavailable();
      }

      balances.set(memberId, {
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
      status:
        "available",

      balances,
    };

  } catch {
    return {
      status:
        "unavailable",

      balances:
        new Map(),
    };
  }
}


/* ============================================================================
   HISTORICAL DISPLAY FIELDS
============================================================================ */

function historicalFields(
  history,
  id
) {
  return {
    historicalOnly:
      true,

    ...(
      history.balances.get(id) || {
        historicalDirectEarnings:
          null,

        historicalTeamEarnings:
          null,

        historicalTotalReferralEarnings:
          null,

        reconciliationStatus:
          null,

        historicalStatus:
          history.status === "available"
            ? "not_recorded"
            : "unavailable",
      }
    ),
  };
}


/* ============================================================================
   PRIVATE MEMBER RECORDS

   Only retrieve display names for members who belong
   to the authenticated member's network.
============================================================================ */

async function readPrivateMembers(
  client,
  allowedIds
) {
  const allowed = new Set(
    allowedIds
  );

  const members = await readForMembers(
    [...allowed],

    batch =>
      client
        .from("signups")
        .select(
          "id," +
          "first_name," +
          "last_name," +
          "full_name"
        )
        .in(
          "id",
          batch
        )
        .order("id")
  );

  const membersById = new Map();

  for (const member of members) {
    const memberId = text(
      member.id
    );

    if (
      !memberId ||
      !allowed.has(memberId) ||
      membersById.has(memberId)
    ) {
      throw unavailable();
    }

    membersById.set(
      memberId,
      member
    );
  }

  if (
    membersById.size !== allowed.size
  ) {
    throw unavailable();
  }

  return membersById;
}


/* ============================================================================
   PRIVATE REWARD AWARDS

   Only load reward recipients inside the authenticated
   member's approved two-level network.
============================================================================ */

async function readPrivateAwards(
  client,
  allowedIds
) {
  return readForMembers(
    allowedIds,

    batch =>
      client
        .from("clr_reward_awards")
        .select(
          "id," +
          "recipient_signup_id," +
          "award_kind," +
          "status," +
          "currency," +
          "amount_cents"
        )
        .in(
          "recipient_signup_id",
          batch
        )
        .in(
          "award_kind",
          [
            "direct",
            "second_level",
          ]
        )
        .order("id")
  );
}


/* ============================================================================
   QUALIFIED RECRUIT RECORDS
============================================================================ */

async function readQualifications(
  client,
  sponsorIds
) {
  return readForMembers(
    sponsorIds,

    batch =>
      client
        .from(
          "clr_recruit_qualifications"
        )
        .select(
          "referrer_signup_id," +
          "recruited_signup_id," +
          "status"
        )
        .in(
          "referrer_signup_id",
          batch
        )
        .eq(
          "status",
          "qualified"
        )
        .order("recruited_signup_id")
  );
}


/* ============================================================================
   MEMBER GROUP INITIALIZATION
============================================================================ */

function createMemberGroup(
  id,
  relationship
) {
  return {
    id,

    relationship,

    direct:
      0,

    team:
      0,

    qualifiedDirect:
      0,

    qualifiedTeam:
      0,

    directCents:
      0,

    teamCents:
      0,
  };
}


/* ============================================================================
   REFERRAL STATISTICS

   Calculate aggregate direct and second-level counts
   for the authorized leaderboard members.

   Additional downstream member names and IDs are never
   included in the API response.
============================================================================ */

async function calculateReferralStatistics(
  client,
  groups
) {
  const visibleIds = new Set(
    groups.keys()
  );

  if (!visibleIds.size) {
    return;
  }

  const firstLinks = await readReferralLinks(
    client,
    [...visibleIds]
  );

  const parents = new Map();

  const firstChildren = new Set();


  /* ------------------------------------------------------------------------
     DIRECT REFERRAL COUNTS
  ------------------------------------------------------------------------ */

  for (const link of firstLinks) {
    const sponsor = text(
      link.referrer_signup_id
    );

    const recruit = text(
      link.recruited_signup_id
    );

    if (
      !sponsor ||
      !recruit ||
      !visibleIds.has(sponsor) ||
      sponsor === recruit ||
      parents.has(recruit)
    ) {
      throw unavailable();
    }

    parents.set(
      recruit,
      sponsor
    );

    firstChildren.add(recruit);

    groups.get(sponsor).direct++;
  }


  /* ------------------------------------------------------------------------
     SECOND-LEVEL COUNTS

     Reuse previously loaded relationships when a child
     is already one of the visible leaderboard members.
  ------------------------------------------------------------------------ */

  const additionalSponsors = [
    ...firstChildren,
  ].filter(
    id => !visibleIds.has(id)
  );

  const additionalLinks =
    await readReferralLinks(
      client,
      additionalSponsors
    );

  for (const link of additionalLinks) {
    const sponsor = text(
      link.referrer_signup_id
    );

    const recruit = text(
      link.recruited_signup_id
    );

    if (
      !sponsor ||
      !recruit ||
      !firstChildren.has(sponsor) ||
      visibleIds.has(sponsor) ||
      sponsor === recruit ||
      parents.has(recruit)
    ) {
      throw unavailable();
    }

    parents.set(
      recruit,
      sponsor
    );
  }

  for (
    const [recruit, sponsor] of parents
  ) {
    const grandparent =
      parents.get(sponsor);

    if (!grandparent) {
      continue;
    }

    if (grandparent === recruit) {
      throw unavailable();
    }

    if (visibleIds.has(grandparent)) {
      groups.get(grandparent).team++;
    }
  }


  /* ------------------------------------------------------------------------
     QUALIFIED RECRUIT COUNTS
  ------------------------------------------------------------------------ */

  const qualificationSponsors = [
    ...new Set([
      ...visibleIds,
      ...firstChildren,
    ]),
  ];

  const qualifications =
    await readQualifications(
      client,
      qualificationSponsors
    );

  const qualified = new Set();

  for (const row of qualifications) {
    const recruit = text(
      row.recruited_signup_id
    );

    const sponsor = text(
      row.referrer_signup_id
    );

    if (
      !recruit ||
      !sponsor ||
      row.status !== "qualified" ||
      parents.get(recruit) !== sponsor ||
      qualified.has(recruit)
    ) {
      throw unavailable();
    }

    qualified.add(recruit);

    if (visibleIds.has(sponsor)) {
      groups.get(sponsor)
        .qualifiedDirect++;
    }

    const grandparent =
      parents.get(sponsor);

    if (
      grandparent &&
      visibleIds.has(grandparent)
    ) {
      groups.get(grandparent)
        .qualifiedTeam++;
    }
  }
}


/* ============================================================================
   VERIFIED REWARD CALCULATIONS
============================================================================ */

function calculateRewardAwards(
  awards,
  groups
) {
  const seen = new Set();

  for (const award of awards) {
    const recipient = text(
      award.recipient_signup_id
    );

    if (
      !award.id ||
      !recipient ||
      !groups.has(recipient) ||
      seen.has(award.id) ||
      award.currency !== "usd" ||
      !AWARD_STATUSES.has(
        award.status
      ) ||
      ![
        "direct",
        "second_level",
      ].includes(
        award.award_kind
      )
    ) {
      throw unavailable();
    }

    const amount = cents(
      award.amount_cents
    );

    const expectedAmount =
      award.award_kind === "direct"
        ? DIRECT_REWARD_CENTS
        : TEAM_REWARD_CENTS;

    if (amount !== expectedAmount) {
      throw unavailable();
    }

    seen.add(award.id);

    /*
     * Reversed awards must never increase
     * recorded leaderboard earnings.
     */

    if (award.status === "reversed") {
      continue;
    }

    const entry = groups.get(
      recipient
    );

    const field =
      award.award_kind === "direct"
        ? "directCents"
        : "teamCents";

    entry[field] = cents(
      entry[field] + amount
    );
  }
}


/* ============================================================================
   PRIVATE LEADERBOARD ROW
============================================================================ */

function buildLeaderboardRow(
  entry,
  member,
  history
) {
  const name = nameOf(member);

  const directEarnings =
    entry.directCents / 100;

  const teamEarnings =
    entry.teamCents / 100;

  const total = cents(
    entry.directCents +
    entry.teamCents
  ) / 100;

  const approved =
    entry.qualifiedDirect +
    entry.qualifiedTeam;

  const totalReferrals =
    entry.direct +
    entry.team;

  const pending = Math.max(
    0,
    totalReferrals - approved
  );

  return {
    /* ----------------------------------------------------------------------
       MEMBER DISPLAY
    ---------------------------------------------------------------------- */

    id:
      entry.id,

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

    initials:
      initialsOf(name),


    /* ----------------------------------------------------------------------
       PRIVATE RELATIONSHIP
    ---------------------------------------------------------------------- */

    relationship:
      entry.relationship,

    relationshipLabel:
      entry.relationship === "direct"
        ? "Direct Referral"
        : "Team Referral",

    referralLevel:
      entry.relationship === "direct"
        ? 1
        : 2,

    referral_level:
      entry.relationship === "direct"
        ? 1
        : 2,


    /* ----------------------------------------------------------------------
       REFERRAL COUNTS
    ---------------------------------------------------------------------- */

    directReferrals:
      entry.direct,

    direct_referrals:
      entry.direct,

    teamReferrals:
      entry.team,

    team_referrals:
      entry.team,

    totalReferrals,

    total_referrals:
      totalReferrals,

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

    pendingReferrals:
      pending,

    pending_referrals:
      pending,


    /* ----------------------------------------------------------------------
       VERIFIED CURRENT EARNINGS
    ---------------------------------------------------------------------- */

    directEarnings,

    direct_earnings:
      directEarnings,

    teamEarnings,

    team_earnings:
      teamEarnings,

    earnedAmount:
      total,

    earned_amount:
      total,

    totalEarned:
      total,

    total_earned:
      total,


    /* ----------------------------------------------------------------------
       COMPANY-BUILDING POOL

       Pool accounting remains separate.
    ---------------------------------------------------------------------- */

    growthPoolCredit:
      null,

    growth_pool_credit:
      null,


    /* ----------------------------------------------------------------------
       HISTORICAL EARNINGS
    ---------------------------------------------------------------------- */

    ...historicalFields(
      history,
      entry.id
    ),


    /* ----------------------------------------------------------------------
       PAYOUT INFORMATION
    ---------------------------------------------------------------------- */

    earningsIncludeHeldAwards:
      true,

    payoutEligible:
      null,
  };
}


/* ============================================================================
   LOAD PRIVATE LEADERBOARD
============================================================================ */

async function loadLeaderboard(
  client,
  authenticatedMemberId
) {
  const network =
    await resolvePrivateNetwork(
      client,
      authenticatedMemberId
    );

  const allowedIds = [
    ...network.allowedIds,
  ];


  /* ------------------------------------------------------------------------
     EMPTY MEMBER NETWORK

     Never fall back to the company-wide leaderboard.
  ------------------------------------------------------------------------ */

  if (!allowedIds.length) {
    return {
      rows:
        [],

      history: {
        status:
          "available",

        balances:
          new Map(),
      },

      network: {
        directCount:
          0,

        teamCount:
          0,

        totalCount:
          0,
      },
    };
  }


  /* ------------------------------------------------------------------------
     LOAD AUTHORIZED RECORDS
  ------------------------------------------------------------------------ */

  const [
    membersById,
    awards,
    history,
  ] = await Promise.all([
    readPrivateMembers(
      client,
      allowedIds
    ),

    readPrivateAwards(
      client,
      allowedIds
    ),

    readHistory(
      client,
      allowedIds
    ),
  ]);


  /* ------------------------------------------------------------------------
     INITIALIZE PRIVATE MEMBER GROUPS
  ------------------------------------------------------------------------ */

  const groups = new Map();

  for (const memberId of allowedIds) {
    if (
      memberId === network.viewerId ||
      !network.allowedIds.has(memberId) ||
      !membersById.has(memberId)
    ) {
      throw unavailable();
    }

    const relationship =
      network.relationships.get(
        memberId
      );

    if (
      ![
        "direct",
        "team",
      ].includes(relationship)
    ) {
      throw unavailable();
    }

    groups.set(
      memberId,

      createMemberGroup(
        memberId,
        relationship
      )
    );
  }


  /* ------------------------------------------------------------------------
     CALCULATE REFERRAL STATISTICS
  ------------------------------------------------------------------------ */

  await calculateReferralStatistics(
    client,
    groups
  );


  /* ------------------------------------------------------------------------
     CALCULATE VERIFIED REWARD TOTALS
  ------------------------------------------------------------------------ */

  calculateRewardAwards(
    awards,
    groups
  );


  /* ------------------------------------------------------------------------
     CONSTRUCT PRIVATE LEADERBOARD
  ------------------------------------------------------------------------ */

  const rows = [];

  for (const entry of groups.values()) {
    if (
      entry.id === network.viewerId ||
      !network.allowedIds.has(entry.id)
    ) {
      throw unavailable();
    }

    const member = membersById.get(
      entry.id
    );

    if (!member) {
      throw unavailable();
    }

    rows.push(
      buildLeaderboardRow(
        entry,
        member,
        history
      )
    );
  }


  /* ------------------------------------------------------------------------
     FINAL RESPONSE PRIVACY CHECK
  ------------------------------------------------------------------------ */

  if (
    rows.some(
      row =>
        row.id === network.viewerId ||
        !network.allowedIds.has(row.id)
    )
  ) {
    throw unavailable();
  }

  return {
    rows,

    history,

    network: {
      directCount:
        network.directCount,

      teamCount:
        network.teamCount,

      totalCount:
        network.totalCount,
    },
  };
}


/* ============================================================================
   FINANCIAL SUMMARY TOTALS
============================================================================ */

function totals(
  rows,
  field
) {
  const totalCents = rows.reduce(
    (sum, row) =>
      cents(
        sum +
        Math.round(
          row[field] * 100
        )
      ),

    0
  );

  return totalCents / 100;
}


/* ============================================================================
   REQUEST LIMIT VALIDATION
============================================================================ */

function parseLimit(value) {
  if (value === undefined) {
    return DEFAULT_LIMIT;
  }

  if (
    typeof value !== "string" &&
    typeof value !== "number"
  ) {
    return null;
  }

  if (
    !/^\d+$/.test(
      String(value)
    )
  ) {
    return null;
  }

  const number = Number(value);

  return (
    Number.isSafeInteger(number) &&
    number >= 1 &&
    number <= MAX_LIMIT
  )
    ? number
    : null;
}


/* ============================================================================
   PRIVATE CURRENT RANKINGS
============================================================================ */

function rankCurrentLeaderboard(
  rows,
  includeZero
) {
  return rows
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

        a.id.localeCompare(
          b.id
        )
    )
    .map(
      (row, index) => ({
        ...row,

        rank:
          index + 1,
      })
    );
}


/* ============================================================================
   PRIVATE HISTORICAL RANKINGS
============================================================================ */

function rankHistoricalLeaderboard(
  rows,
  history,
  limit
) {
  if (
    history.status !== "available"
  ) {
    return [];
  }

  return rows
    .filter(
      row =>
        row.historicalTotalReferralEarnings >
        0
    )
    .sort(
      (a, b) =>
        b.historicalTotalReferralEarnings -
          a.historicalTotalReferralEarnings ||

        a.id.localeCompare(
          b.id
        )
    )
    .slice(
      0,
      limit
    )
    .map(
      (row, index) => ({
        rank:
          index + 1,

        name:
          row.name,

        referralName:
          row.referralName,

        relationship:
          row.relationship,

        relationshipLabel:
          row.relationshipLabel,

        ...historicalFields(
          history,
          row.id
        ),

        payoutEligible:
          null,
      })
    );
}


/* ============================================================================
   PRIVATE LEADERBOARD API HANDLER
============================================================================ */

export function createMonthlyLeaderboardHandler({
  authenticate =
    getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  now =
    () => new Date(),
} = {}) {
  return async function handler(
    req,
    res
  ) {
    /* ======================================================================
       PRIVATE CACHE PROTECTION

       Prevent one member's response from being cached
       and served to another member.
    ====================================================================== */

    setNoStore(res);

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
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
      "Pragma",
      "no-cache"
    );


    /* ======================================================================
       REQUEST METHOD
    ====================================================================== */

    if (
      req.method !== "GET"
    ) {
      res.setHeader(
        "Allow",
        "GET"
      );

      return sendJson(
        res,
        405,
        {
          ok:
            false,

          success:
            false,

          message:
            "Method not allowed. Use GET.",
        }
      );
    }

    try {
      /* ====================================================================
         AUTHENTICATION
      ==================================================================== */

      const context =
        await authenticate(req);

      if (
        !context?.member?.id
      ) {
        return sendJson(
          res,
          401,
          {
            ok:
              false,

            success:
              false,

            message:
              "Please sign in.",
          }
        );
      }


      /* ====================================================================
         PORTAL ACCESS VALIDATION
      ==================================================================== */

      if (
        context.entitlements
          ?.canAccessPortal !== true
      ) {
        return sendJson(
          res,
          403,
          {
            ok:
              false,

            success:
              false,

            message:
              "Portal access is unavailable.",
          }
        );
      }


      /* ====================================================================
         ACTIVE MEMBERSHIP VALIDATION
      ==================================================================== */

      const entitlements =
        context.entitlements;

      if (
        entitlements.membershipActive !== true ||
        entitlements.canRecruit !== true
      ) {
        return sendJson(
          res,
          403,
          {
            ok:
              false,

            success:
              false,

            code:
              "MEMBERSHIP_REQUIRED",

            message:
              "An active membership is required to view your referral network.",
          }
        );
      }


      /* ====================================================================
         FOUNDER MEMBERSHIP VALIDATION
      ==================================================================== */

      if (
        entitlements.membershipType ===
          "founder" &&
        entitlements.isLifetimeFounder !==
          true
      ) {
        return sendJson(
          res,
          403,
          {
            ok:
              false,

            success:
              false,

            code:
              "FOUNDER_VERIFICATION_REQUIRED",

            message:
              "Your Founder membership requires verification.",
          }
        );
      }


      /* ====================================================================
         AUTHENTICATED MEMBER ID

         Never use req.query.memberId or a browser-selected
         account to determine visibility.
      ==================================================================== */

      const authenticatedMemberId = text(
        context.member.id
      );

      if (!authenticatedMemberId) {
        throw unavailable();
      }


      /* ====================================================================
         REQUEST OPTIONS
      ==================================================================== */

      const limit = parseLimit(
        req.query?.limit ??
        req.query?.per_page
      );

      const includeZero =
        String(
          req.query?.include_zero ??
          "true"
        ).toLowerCase() !== "false";

      if (limit === null) {
        return sendJson(
          res,
          400,
          {
            ok:
              false,

            success:
              false,

            message:
              "Limit must be an integer from 1 to 100.",
          }
        );
      }


      /* ====================================================================
         LOAD PRIVATE MEMBER NETWORK
      ==================================================================== */

      const client =
        await getClient();

      const {
        rows,
        history,
        network,
      } = await loadLeaderboard(
        client,
        authenticatedMemberId
      );


      /* ====================================================================
         CURRENT VERIFIED LEADERBOARD
      ==================================================================== */

      const ranked =
        rankCurrentLeaderboard(
          rows,
          includeZero
        );


      /* ====================================================================
         HISTORICAL EARNINGS LEADERBOARD
      ==================================================================== */

      const historicalLeaderboard =
        rankHistoricalLeaderboard(
          rows,
          history,
          limit
        );


      /* ====================================================================
         VISIBLE LEADERBOARD MEMBERS
      ==================================================================== */

      const visible = ranked.slice(
        0,
        limit
      );


      /* ====================================================================
         PRIVATE NETWORK FINANCIAL TOTALS
      ==================================================================== */

      const direct = totals(
        ranked,
        "directEarnings"
      );

      const team = totals(
        ranked,
        "teamEarnings"
      );

      const total = totals(
        ranked,
        "totalEarned"
      );


      /* ====================================================================
         DATE INFORMATION
      ==================================================================== */

      const date = now();

      if (
        !(date instanceof Date) ||
        !Number.isFinite(date.getTime())
      ) {
        throw unavailable();
      }

      const monthKey =
        date.toISOString().slice(0, 7);

      const monthLabel =
        new Intl.DateTimeFormat(
          "en-US",
          {
            month:
              "long",

            year:
              "numeric",

            timeZone:
              "UTC",
          }
        ).format(date);


      /* ====================================================================
         EMPTY NETWORK INFORMATION
      ==================================================================== */

      const emptyNetwork =
        network.totalCount === 0;

      const emptyLeaderboard =
        visible.length === 0;

      const message = emptyNetwork
        ? "You have not referred any members yet. Share your referral link to start building your team."

        : emptyLeaderboard
          ? "No members in your network match the selected leaderboard filters."

          : "Your private referral leaderboard has been loaded.";


      /* ====================================================================
         SUCCESS RESPONSE
      ==================================================================== */

      return sendJson(
        res,
        200,
        {
          ok:
            true,

          success:
            true,

          authenticated:
            true,

          message,

          /* ---------------------------------------------------------------
             PRIVACY INFORMATION
          --------------------------------------------------------------- */

          privateLeaderboard:
            true,

          leaderboardScope:
            LEADERBOARD_SCOPE,

          historicalLeaderboardScope:
            LEADERBOARD_SCOPE,

          globalLeaderboard:
            false,

          maximumVisibleReferralLevels:
            2,

          emptyNetwork,

          emptyLeaderboard,

          leaderboardAvailable:
            true,

          leaderboardEmpty:
            emptyLeaderboard,

          leaderboardMessage:
            message,


          /* ---------------------------------------------------------------
             MEMBERSHIP INFORMATION
          --------------------------------------------------------------- */

          membershipType:
            entitlements.membershipType,

          isLifetimeFounder:
            entitlements.isLifetimeFounder === true,


          /* ---------------------------------------------------------------
             DATE INFORMATION

             Existing endpoint compatibility is preserved.
             Recorded earnings remain lifetime earnings.
          --------------------------------------------------------------- */

          month_key:
            monthKey,

          month_label:
            monthLabel,

          earningsPeriod:
            "lifetime",

          leaderboardBasis:
            "recorded_direct_and_second_level_awards",


          /* ---------------------------------------------------------------
             HISTORICAL EARNINGS
          --------------------------------------------------------------- */

          historicalLeaderboardBasis:
            "legacy_opening_balance_total",

          historicalLeaderboardStatus:
            history.status,

          historicalLeaderboard,

          historicalLeaderboardEmpty:
            historicalLeaderboard.length === 0,


          /* ---------------------------------------------------------------
             PROGRAM REWARD RULES
          --------------------------------------------------------------- */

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

            leaderboard_visibility:
              "Direct and second-level referrals only",

            maximum_visible_levels:
              2,
          },


          /* ---------------------------------------------------------------
             AUTHENTICATED MEMBER'S NETWORK COUNTS
          --------------------------------------------------------------- */

          network: {
            directReferrals:
              network.directCount,

            teamReferrals:
              network.teamCount,

            totalMembers:
              network.totalCount,

            visibility:
              LEADERBOARD_SCOPE,
          },


          /* ---------------------------------------------------------------
             PRIVATE LEADERBOARD SUMMARY
          --------------------------------------------------------------- */

          summary: {
            totalMembers:
              rows.length,

            total_members:
              rows.length,

            totalLeaderboardMembers:
              ranked.length,

            total_leaderboard_members:
              ranked.length,

            directReferralCount:
              network.directCount,

            direct_referral_count:
              network.directCount,

            secondLevelReferralCount:
              network.teamCount,

            second_level_referral_count:
              network.teamCount,

            totalNetworkCount:
              network.totalCount,

            total_network_count:
              network.totalCount,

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

            privateLeaderboard:
              true,

            earningsIncludeHeldAwards:
              true,

            payoutEligible:
              null,
          },


          /* ---------------------------------------------------------------
             EXISTING RESPONSE ALIASES

             Every alias contains the same private member list.
          --------------------------------------------------------------- */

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

          fetchedAt:
            date.toISOString(),
        }
      );

    } catch (error) {
      /* ====================================================================
         SAFE ERROR RESPONSE

         Never expose raw database errors or internal
         financial records to the browser.
      ==================================================================== */

      const httpStatus = [
        401,
        403,
        503,
      ].includes(error?.status)
        ? error.status
        : 503;

      return sendJson(
        res,
        httpStatus,
        {
          ok:
            false,

          success:
            false,

          code:
            httpStatus === 401
              ? "AUTHENTICATION_REQUIRED"

              : httpStatus === 403
                ? "MEMBERSHIP_ACCESS_REQUIRED"

                : "LEADERBOARD_UNAVAILABLE",

          message:
            httpStatus === 401
              ? "Please sign in."

              : httpStatus === 403
                ? "Portal access is unavailable."

                : "Unable to load your private referral leaderboard right now. Please try again.",
        }
      );
    }
  };
}


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default createMonthlyLeaderboardHandler();