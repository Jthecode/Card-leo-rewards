/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 135 — api/portal/referral-tower.js
 * ============================================================================
 *
 * PRIVATE REFERRAL TOWER API
 *
 * GET /api/portal/referral-tower
 *
 * Supports:
 * - Regular memberships
 * - Lifetime Founder memberships
 * - Registered Testing Center accounts
 * - Direct referrals
 * - Second-level team referrals
 * - Private referral leaderboards
 * - Private historical earnings
 * - Recruitment bonus progress
 *
 * PRIVACY RULES
 *
 * Every production leaderboard is restricted to the authenticated
 * member's verified direct and second-level referral relationships.
 *
 * No client-provided member ID determines leaderboard visibility.
 *
 * This endpoint does not issue payments, modify financial records,
 * grant memberships or execute payouts.
 * ============================================================================
 */

import {
  createMemberEntitlements,
} from "../../lib/member-entitlements.js";

import {
  getReferralOverview as loadReferralOverview,
  buildReferralUrl,
} from "../../lib/referrals.js";

import {
  getTestingMemberView,
} from "../auth/me.js";

import {
  requireTestingEnvironment,
} from "../../lib/testing-config.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore,
} from "../../lib/responses.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../../lib/logger.js";


/* ============================================================================
   PROGRAM CONSTANTS
============================================================================ */

const MAX_FLOORS = 12;

const MAX_LEADERBOARD_ROWS = 10;

const QUERY_BATCH_SIZE = 50;

const DIRECT_AMOUNT =
  PROGRAM_RULES.monthlyAllocation.directReferralCents / 100;

const MILESTONE =
  PROGRAM_RULES.referral.personalRecruitsPerMilestone;

const BONUS =
  PROGRAM_RULES.referral.bonusCentsPerMilestone / 100;

const ACTIVE = new Set([
  "active",
  "approved",
  "invited",
]);

const VALID_AWARD_STATUSES = new Set([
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

const text = value =>
  String(value ?? "").trim();

const status = value =>
  text(value).toLowerCase();

const object = value =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const title = value =>
  text(value)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(
      part =>
        part[0].toUpperCase() +
        part.slice(1).toLowerCase()
    )
    .join(" ");

const safeDate = value =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const displayName = row =>
  text(row.full_name) ||
  [
    text(row.first_name),
    text(row.last_name),
  ].filter(Boolean).join(" ");


/* ============================================================================
   ERROR HANDLING
============================================================================ */

function unavailable() {
  return Object.assign(
    new Error(
      "Verified referral tower data is unavailable."
    ),
    {
      status: 503,
      code: "REFERRAL_TOWER_UNAVAILABLE",
    }
  );
}


/* ============================================================================
   FINANCIAL VALIDATION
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

function recordedMoney(value) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isSafeInteger(
      Math.round(value * 100)
    ) ||
    Math.abs(
      value * 100 - Math.round(value * 100)
    ) > 0.000001
  ) {
    throw unavailable();
  }

  return Math.round(value * 100) / 100;
}


/* ============================================================================
   DATABASE HELPERS
============================================================================ */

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

  for (
    let offset = 0;
    offset <= 100000;
    offset += 500
  ) {
    const page = await read(
      build().range(
        offset,
        offset + 499
      )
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


/* ============================================================================
   PRIVATE BATCHED DATABASE QUERIES

   Only query records belonging to approved member IDs.
============================================================================ */

async function readForMembers(ids, build) {
  const uniqueIds = [
    ...new Set(ids),
  ].filter(Boolean);

  if (!uniqueIds.length) {
    return [];
  }

  const results = [];

  for (
    let index = 0;
    index < uniqueIds.length;
    index += QUERY_BATCH_SIZE
  ) {
    const batch = uniqueIds.slice(
      index,
      index + QUERY_BATCH_SIZE
    );

    const rows = await readAll(
      () => build(batch)
    );

    results.push(...rows);

    if (results.length > 100000) {
      throw unavailable();
    }
  }

  return results;
}


/* ============================================================================
   PRIVATE HISTORICAL OPENING BALANCES

   Historical balances are restricted to verified network members.
============================================================================ */

async function historicalBalances(
  client,
  allowedIds
) {
  try {
    const allowed = new Set(allowedIds);

    const rows = await readForMembers(
      [...allowed],
      batch =>
        client
          .from("clr_legacy_opening_balances")
          .select(
            "signup_id," +
            "direct_cents," +
            "team_cents," +
            "total_cents," +
            "currency," +
            "reconciliation_status," +
            "source"
          )
          .in("signup_id", batch)
          .order("signup_id")
    );

    const balances = new Map();

    for (const row of rows) {
      const id = text(row.signup_id);

      const direct = cents(row.direct_cents);

      const team = cents(row.team_cents);

      const total = cents(row.total_cents);

      if (
        !id ||
        !allowed.has(id) ||
        balances.has(id) ||
        row.currency !== "usd" ||
        row.source !== "legacy_signup_records" ||
        ![
          "pending_review",
          "reconciled",
        ].includes(row.reconciliation_status) ||
        !Number.isSafeInteger(direct + team) ||
        direct + team !== total
      ) {
        throw unavailable();
      }

      balances.set(id, {
        status: "recorded",

        historicalDirectEarnings:
          direct / 100,

        historicalTeamEarnings:
          team / 100,

        historicalTotalReferralEarnings:
          total / 100,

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


/* ============================================================================
   HISTORICAL DISPLAY FIELDS
============================================================================ */

function historicalFields(history, id) {
  return (
    history.balances.get(id) || {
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
    }
  );
}


/* ============================================================================
   REFERRAL LINK
============================================================================ */

function referralLink(member, env) {
  const code = text(member.referral_code);

  if (!code) {
    return "";
  }

  try {
    const url = new URL(
      env.CARDLEO_SITE_URL ||
      env.APP_BASE_URL ||
      "https://www.cardleorewards.com"
    );

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      throw unavailable();
    }

    return buildReferralUrl(
      code,
      {
        origin: url.origin,
      }
    );

  } catch {
    throw unavailable();
  }
}


/* ============================================================================
   REFERRAL DISPLAY MAPPING
============================================================================ */

function mapReferral(row) {
  const state = status(
    row.accountStatus ||
    row.status ||
    "pending"
  );

  const approved = ACTIVE.has(state);

  return {
    id:
      row.recruited_signup_id,

    name:
      displayName(row) || "New Member",

    email:
      row.relationship === "direct"
        ? row.email || ""
        : "",

    relationship:
      row.relationship,

    status:
      state,

    statusLabel:
      title(state),

    approved,

    pending:
      !approved,

    approvalIsDisplayOnly:
      true,

    amount:
      null,

    pendingAmount:
      null,

    rewardAmountAvailable:
      false,

    rewardBasis:
      "per_verified_monthly_payment",

    joinedAt:
      safeDate(row.created_at),
  };
}


/* ============================================================================
   REFERRAL TOWER FLOORS
============================================================================ */

function towerFloors(referrals) {
  const visible = [...referrals]
    .sort(
      (a, b) =>
        (Date.parse(a.joinedAt) || 0) -
        (Date.parse(b.joinedAt) || 0)
    )
    .slice(0, MAX_FLOORS);

  return Array.from(
    {
      length: MAX_FLOORS,
    },
    (_, index) => {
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

        state:
          referral.approved
            ? "registered"
            : referral.pending
              ? "pending"
              : "closed",

        registered: true,

        earningsVerifiedForThisFloor:
          false,

        label:
          referral.name,

        amount:
          null,

        referral,
      };
    }
  );
}


/* ============================================================================
   VERIFIED REFERRAL OVERVIEW

   The authenticated member's identity must match all returned data.

   Direct:
   Member A referred Member B.

   Team:
   Member B referred Member C.
   Member A is the second-level referrer.
============================================================================ */

async function verifiedOverview(
  getOverview,
  member,
  entitlements
) {
  const data = await getOverview({
    memberId: member.id,
  });

  if (
    data?.memberId !== member.id ||
    data.canRecruit !== true ||
    data.membershipType !==
      entitlements.membershipType ||
    !Array.isArray(data.referrals) ||
    data.recruitmentBonus?.memberId !==
      member.id ||
    status(data.referralCode) !==
      status(member.referral_code)
  ) {
    throw unavailable();
  }

  const seen = new Set();

  const parents = new Set(
    data.referrals
      .filter(
        row =>
          row.relationship === "direct" &&
          row.referrer_signup_id === member.id
      )
      .map(
        row =>
          text(row.recruited_signup_id)
      )
  );

  for (const row of data.referrals) {
    const child = text(
      row.recruited_signup_id
    );

    if (
      !child ||
      child !== row.recruited_signup_id ||
      child === member.id ||
      seen.has(child) ||
      ![
        "direct",
        "team",
      ].includes(row.relationship)
    ) {
      throw unavailable();
    }

    if (
      row.relationship === "direct" &&
      row.referrer_signup_id !== member.id
    ) {
      throw unavailable();
    }

    if (
      row.relationship === "team" &&
      (
        !parents.has(
          row.referrer_signup_id
        ) ||
        row.referrer_signup_id === child ||
        row.second_level_referrer_signup_id !==
          member.id
      )
    ) {
      throw unavailable();
    }

    seen.add(child);
  }

  for (
    const key of [
      "directEarnings",
      "teamEarnings",
      "totalRecruitmentBonusEarned",
    ]
  ) {
    recordedMoney(
      data.summary?.[key]
    );
  }

  return data;
}


/* ============================================================================
   PRIVATE NETWORK VERIFICATION

   The database must independently confirm each referral relationship.

   No URL parameter, request body, email or client-supplied ID can
   expand the authenticated member's network.
============================================================================ */

async function privateNetwork(
  client,
  member,
  overview
) {
  const viewerId = text(member.id);

  if (
    !viewerId ||
    overview.memberId !== viewerId
  ) {
    throw unavailable();
  }

  const direct = new Set();

  const team = new Set();

  const allowed = new Set();

  const viewerParentRows = await read(
    client
      .from("clr_referral_links")
      .select(
        "referrer_signup_id"
      )
      .eq(
        "recruited_signup_id",
        viewerId
      )
      .limit(2)
  );

  if (
    !Array.isArray(viewerParentRows) ||
    viewerParentRows.length > 1
  ) {
    throw unavailable();
  }

  const viewerSponsor = text(
    viewerParentRows[0]?.referrer_signup_id
  );

  const directLinks = await readAll(
    () =>
      client
        .from("clr_referral_links")
        .select(
          "referrer_signup_id," +
          "recruited_signup_id"
        )
        .eq(
          "referrer_signup_id",
          viewerId
        )
        .order("recruited_signup_id")
  );

  for (const link of directLinks) {
    const id = text(
      link.recruited_signup_id
    );

    if (
      !id ||
      id === viewerId ||
      id === viewerSponsor ||
      direct.has(id) ||
      link.referrer_signup_id !== viewerId
    ) {
      throw unavailable();
    }

    direct.add(id);
  }

  const teamLinks = await readForMembers(
    [...direct],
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
        .order("recruited_signup_id")
  );

  const teamParents = new Map();

  for (const link of teamLinks) {
    const id = text(
      link.recruited_signup_id
    );

    const parent = text(
      link.referrer_signup_id
    );

    if (
      !id ||
      !parent ||
      !direct.has(parent) ||
      id === viewerId ||
      id === viewerSponsor ||
      id === parent ||
      direct.has(id) ||
      team.has(id)
    ) {
      throw unavailable();
    }

    team.add(id);

    teamParents.set(
      id,
      parent
    );
  }

  /*
   * Require a verified relationship in both the referral
   * overview and the permanent referral-link records.
   */

  for (const referral of overview.referrals) {
    const id = text(
      referral.recruited_signup_id
    );

    if (
      referral.relationship === "direct"
    ) {
      if (!direct.has(id)) {
        throw unavailable();
      }

      allowed.add(id);

      continue;
    }

    if (
      referral.relationship === "team"
    ) {
      if (
        !team.has(id) ||
        teamParents.get(id) !==
          referral.referrer_signup_id
      ) {
        throw unavailable();
      }

      allowed.add(id);

      continue;
    }

    throw unavailable();
  }

  allowed.delete(viewerId);

  if (viewerSponsor) {
    allowed.delete(viewerSponsor);
  }

  return {
    viewerId,
    allowed,
    direct,
    team,
  };
}


/* ============================================================================
   PRIVATE PRODUCTION LEADERBOARD

   Only the authenticated member's verified direct and team
   referrals are eligible for display.

   The authenticated member's own financial totals are computed
   separately for their personal summary.
============================================================================ */

async function leaderboard(
  client,
  member,
  overview
) {
  const network = await privateNetwork(
    client,
    member,
    overview
  );

  const viewerId = network.viewerId;

  const allowed = network.allowed;

  const allowedIds = [...allowed];

  /*
   * Include the authenticated member only for validating
   * their own recorded earnings.
   */

  const financialIds = [
    viewerId,
    ...allowedIds,
  ];

  const financialScope = new Set(
    financialIds
  );

  const [
    links,
    awards,
    qualified,
    history,
  ] = await Promise.all([
    readForMembers(
      allowedIds,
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
          .order("recruited_signup_id")
    ),

    readForMembers(
      financialIds,
      batch =>
        client
          .from("clr_reward_awards")
          .select(
            "id," +
            "recipient_signup_id," +
            "award_kind," +
            "status," +
            "amount_cents," +
            "currency"
          )
          .in(
            "recipient_signup_id",
            batch
          )
          .eq(
            "award_kind",
            "direct"
          )
          .order("id")
    ),

    readForMembers(
      allowedIds,
      batch =>
        client
          .from("clr_recruit_qualifications")
          .select(
            "recruited_signup_id," +
            "referrer_signup_id," +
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
    ),

    historicalBalances(
      client,
      allowedIds
    ),
  ]);

  const groups = new Map();

  const parents = new Map();

  const seenQualified = new Set();

  const seenAwards = new Set();


  /* ------------------------------------------------------------------------
     MEMBER LEADERBOARD GROUP
  ------------------------------------------------------------------------ */

  function group(id) {
    if (
      !id ||
      !financialScope.has(id)
    ) {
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
  }

  /*
   * Always initialize the authenticated member's
   * personal earnings record.
   */

  group(viewerId);

  /*
   * Members can appear in their sponsor's private
   * leaderboard even when they have earned $0.
   */

  for (const id of allowedIds) {
    group(id);
  }


  /* ------------------------------------------------------------------------
     COUNT REFERRAL RELATIONSHIPS
  ------------------------------------------------------------------------ */

  for (const link of links) {
    const sponsor = text(
      link.referrer_signup_id
    );

    const recruit = text(
      link.recruited_signup_id
    );

    if (
      !sponsor ||
      !recruit ||
      !allowed.has(sponsor) ||
      sponsor === recruit ||
      parents.has(recruit)
    ) {
      throw unavailable();
    }

    parents.set(
      recruit,
      sponsor
    );

    group(sponsor).totalReferrals++;
  }


  /* ------------------------------------------------------------------------
     COUNT QUALIFIED REFERRALS
  ------------------------------------------------------------------------ */

  for (const qualification of qualified) {
    const recruit = text(
      qualification.recruited_signup_id
    );

    const sponsor = text(
      qualification.referrer_signup_id
    );

    if (
      qualification.status !== "qualified" ||
      !allowed.has(sponsor) ||
      parents.get(recruit) !== sponsor ||
      seenQualified.has(recruit)
    ) {
      throw unavailable();
    }

    seenQualified.add(recruit);

    group(sponsor).approvedReferrals++;
  }


  /* ------------------------------------------------------------------------
     VERIFIED DIRECT REWARD AWARDS
  ------------------------------------------------------------------------ */

  for (const award of awards) {
    const recipient = text(
      award.recipient_signup_id
    );

    if (
      !award.id ||
      seenAwards.has(award.id) ||
      !financialScope.has(recipient) ||
      award.award_kind !== "direct" ||
      award.currency !== "usd" ||
      !VALID_AWARD_STATUSES.has(
        award.status
      )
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

    const entry = group(recipient);

    entry.earnedCents = cents(
      entry.earnedCents + amount
    );

    if (award.status === "held") {
      entry.heldCents = cents(
        entry.heldCents + amount
      );
    }
  }


  /* ------------------------------------------------------------------------
     AUTHENTICATED MEMBER'S PERSONAL TOTALS
  ------------------------------------------------------------------------ */

  const personal = group(viewerId);


  /* ------------------------------------------------------------------------
     PRIVATE NETWORK RANKINGS
  ------------------------------------------------------------------------ */

  const ranked = [...groups.values()]
    .filter(
      entry =>
        entry.memberId !== viewerId &&
        allowed.has(entry.memberId)
    )
    .map(
      entry => ({
        ...entry,

        pendingReferrals:
          Math.max(
            0,
            entry.totalReferrals -
              entry.approvedReferrals
          ),
      })
    )
    .sort(
      (a, b) =>
        b.earnedCents - a.earnedCents ||
        b.approvedReferrals -
          a.approvedReferrals ||
        a.memberId.localeCompare(
          b.memberId
        )
    )
    .map(
      (entry, index) => ({
        ...entry,

        rank: index + 1,
      })
    );

  const top = ranked.slice(
    0,
    MAX_LEADERBOARD_ROWS
  );


  /* ------------------------------------------------------------------------
     PRIVATE HISTORICAL RANKINGS
  ------------------------------------------------------------------------ */

  const historicalTop = [
    ...history.balances.entries(),
  ]
    .filter(
      ([id, balance]) =>
        id !== viewerId &&
        allowed.has(id) &&
        balance.historicalTotalReferralEarnings > 0
    )
    .sort(
      ([aId, a], [bId, b]) =>
        b.historicalTotalReferralEarnings -
          a.historicalTotalReferralEarnings ||
        aId.localeCompare(bId)
    )
    .slice(
      0,
      MAX_LEADERBOARD_ROWS
    );


  /* ------------------------------------------------------------------------
     RETRIEVE ONLY AUTHORIZED DISPLAY NAMES
  ------------------------------------------------------------------------ */

  const ids = [
    ...new Set([
      ...top.map(
        row => row.memberId
      ),

      ...historicalTop.map(
        ([id]) => id
      ),
    ]),
  ].filter(
    id =>
      id !== viewerId &&
      allowed.has(id)
  );

  const names = ids.length
    ? await read(
        client
          .from("signups")
          .select(
            "id,first_name,last_name,full_name"
          )
          .in("id", ids)
      )
    : [];

  if (!Array.isArray(names)) {
    throw unavailable();
  }

  const namesById = new Map();

  for (const row of names) {
    if (
      !allowed.has(row.id) ||
      row.id === viewerId ||
      !ids.includes(row.id)
    ) {
      throw unavailable();
    }

    namesById.set(
      row.id,
      displayName(row) ||
        "Card Leo Member"
    );
  }

  if (
    ids.some(
      id => !namesById.has(id)
    )
  ) {
    throw unavailable();
  }


  /* ------------------------------------------------------------------------
     PRIVATE RESPONSE
  ------------------------------------------------------------------------ */

  return {
    personal,

    history,

    networkCount:
      allowed.size,

    historicalRows:
      historicalTop.map(
        ([id, balance], index) => ({
          rank:
            index + 1,

          referralName:
            namesById.get(id) ||
            "Card Leo Member",

          relationship:
            network.direct.has(id)
              ? "direct"
              : "team",

          ...balance,
        })
      ),

    rows:
      top.map(
        row => ({
          ...historicalFields(
            history,
            row.memberId
          ),

          rank:
            row.rank,

          referralName:
            namesById.get(row.memberId) ||
            "Card Leo Member",

          relationship:
            network.direct.has(row.memberId)
              ? "direct"
              : "team",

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

          earningsIncludeHeldAwards:
            true,

          payoutEligible:
            null,

          qualificationCountsAreDisplayOnly:
            true,
        })
      ),
  };
}


/* ============================================================================
   RECRUITMENT BONUS MILESTONES
============================================================================ */

function milestones(qualified) {
  if (
    qualified !== null &&
    (
      !Number.isSafeInteger(qualified) ||
      qualified < 0
    )
  ) {
    throw unavailable();
  }

  const next = qualified === null
    ? null
    : (
        Math.floor(
          qualified / MILESTONE
        ) + 1
      ) * MILESTONE;

  return {
    qualifyingPersonalRecruits:
      qualified,

    bonusPerMilestone:
      BONUS,

    nextMilestone:
      next,

    referralsUntilNextMilestone:
      next === null
        ? null
        : next - qualified,
  };
}


/* ============================================================================
   MEMBER RESPONSE
============================================================================ */

function memberPayload(
  row,
  entitlements,
  link,
  simulation = null
) {
  const type =
    simulation?.member.membershipType ||
    entitlements.membershipType;

  return {
    id:
      row.id,

    name:
      displayName(row) ||
      "Card Leo Member",

    email:
      row.email,

    status:
      row.status || "member",

    referralName:
      displayName(row) ||
      row.email ||
      row.id,

    referralLink:
      link,

    referralCode:
      row.referral_code || "",

    membershipType:
      type,

    isLifetimeFounder:
      !simulation &&
      entitlements.isLifetimeFounder,

    founderState:
      simulation
        ? null
        : entitlements.founderState,

    founderSeatNumber:
      simulation
        ? null
        : entitlements.founderSeatNumber,

    monthlyFeeAmount:
      type === "founder"
        ? 0
        : 20,

    activationFeeAmount:
      type === "founder"
        ? 0
        : 25,

    ...(
      simulation
        ? {
            simulated: true,

            simulatedMembershipStatus:
              simulation.member.benefitsActive
                ? "active"
                : simulation.member.missedPeriods.length
                  ? "suspended"
                  : "pending",

            simulatedLifetimeFounder:
              simulation.member.lifetimeFounder,
          }
        : {}
    ),
  };
}


/* ============================================================================
   REFERRAL SUMMARY
============================================================================ */

function baseSummary(
  referrals,
  qualified
) {
  return {
    amountPerApprovedReferral:
      DIRECT_AMOUNT,

    rewardBasis:
      "per_verified_monthly_payment",

    approvalIsDisplayOnly:
      true,

    totalReferrals:
      referrals.length,

    approvedReferrals:
      referrals.filter(
        row => row.approved
      ).length,

    pendingReferrals:
      referrals.filter(
        row => row.pending
      ).length,

    ...milestones(qualified),

    towerLevel:
      Math.min(
        referrals.length,
        MAX_FLOORS
      ),

    maxTowerFloors:
      MAX_FLOORS,

    earningsIncludeHeldAwards:
      true,

    payoutEligible:
      null,

    payoutVerificationRequired:
      true,
  };
}


/* ============================================================================
   TOWER RESPONSE
============================================================================ */

function tower(referrals) {
  return {
    lionsAsset:
      "/assets/cardleo-lions-white-gold.png",

    floors:
      towerFloors(referrals),
  };
}


/* ============================================================================
   PRODUCTION RESPONSE
============================================================================ */

function productionPayload(
  row,
  entitlements,
  overview,
  board,
  env,
  now
) {
  const referrals = overview.referrals
    .filter(
      referral =>
        referral.relationship === "direct"
    )
    .map(mapReferral);

  const teamReferrals = overview.referrals
    .filter(
      referral =>
        referral.relationship === "team"
    )
    .map(mapReferral);

  const earnedAmount = recordedMoney(
    overview.summary.directEarnings
  );

  /*
   * Verify personal direct earnings against the
   * permanent financial reward ledger.
   */

  if (
    board.personal.memberId !== row.id ||
    board.personal.earnedCents !==
      Math.round(earnedAmount * 100)
  ) {
    throw unavailable();
  }

  const link = referralLink(
    row,
    env
  );

  return {
    authenticated:
      true,

    simulated:
      false,

    entitlements: {
      ...entitlements,

      payoutEligible:
        null,

      requiresPayoutChecks:
        true,
    },

    membershipType:
      entitlements.membershipType,

    isLifetimeFounder:
      entitlements.isLifetimeFounder,

    teamRelationshipsPreserved:
      true,

    referralLinkReady:
      Boolean(link),

    member:
      memberPayload(
        row,
        entitlements,
        link
      ),

    summary: {
      ...baseSummary(
        referrals,
        overview.recruitmentBonus
          .qualifyingPersonalRecruits
      ),

      earnedAmount,

      pendingAmount:
        board.personal.heldCents / 100,

      directReferralCount:
        referrals.length,

      secondLevelReferralCount:
        teamReferrals.length,

      totalNetworkCount:
        referrals.length +
        teamReferrals.length,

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

      teamEarnings:
        recordedMoney(
          overview.summary.teamEarnings
        ),

      totalRecruitmentBonusEarned:
        recordedMoney(
          overview.summary
            .totalRecruitmentBonusEarned
        ),

      /*
       * Global rankings are no longer exposed.
       */

      leaderboardRank:
        null,
    },

    recruitmentBonus:
      overview.recruitmentBonus,

    tower:
      tower(referrals),

    referrals,

    teamReferrals,

    /* ----------------------------------------------------------------------
       PRIVATE LEADERBOARD
    ---------------------------------------------------------------------- */

    leaderboard:
      board.rows,

    leaderboardAvailable:
      true,

    leaderboardScope:
      "private_two_level_network",

    leaderboardBasis:
      "recorded_direct_referral_awards",

    leaderboardMemberCount:
      board.networkCount,

    leaderboardEmpty:
      board.rows.length === 0,

    leaderboardMessage:
      board.rows.length === 0
        ? "Your referral network is empty. Invite your first member to get started."
        : "Showing your direct referrals and second-level team members.",

    /* ----------------------------------------------------------------------
       PRIVATE HISTORICAL EARNINGS
    ---------------------------------------------------------------------- */

    historicalLeaderboard:
      board.historicalRows,

    historicalLeaderboardStatus:
      board.history.status,

    historicalLeaderboardBasis:
      "legacy_opening_balance_total",

    historicalLeaderboardScope:
      "private_two_level_network",

    historicalLeaderboardEmpty:
      board.historicalRows.length === 0,

    fetchedAt:
      new Date(now()).toISOString(),
  };
}


/* ============================================================================
   TESTING CENTER REFERRAL MAPPING
============================================================================ */

function simulationReferral(
  member,
  relationship
) {
  const state = member.benefitsActive
    ? "active"
    : member.missedPeriods.length
      ? "suspended"
      : "pending";

  return {
    id:
      member.id,

    name:
      [
        member.firstName,
        member.lastName,
      ].filter(Boolean).join(" ") ||
      "Test Member",

    email:
      "",

    relationship,

    status:
      state,

    statusLabel:
      title(state),

    approved:
      member.benefitsActive,

    pending:
      !member.benefitsActive,

    approvalIsDisplayOnly:
      true,

    amount:
      null,

    pendingAmount:
      null,

    rewardAmountAvailable:
      false,

    rewardBasis:
      "simulated_monthly_payment",

    joinedAt:
      null,

    simulated:
      true,

    referrerModelId:
      member.referrerId,

    membershipType:
      member.membershipType,
  };
}


/* ============================================================================
   TESTING CENTER RESPONSE
============================================================================ */

function testingPayload(
  {
    row,
    context,
    view,
  },
  now
) {
  const direct = view.directReferrals.map(
    member =>
      simulationReferral(
        member,
        "direct"
      )
  );

  const team = view.teamReferrals.map(
    member =>
      simulationReferral(
        member,
        "team"
      )
  );

  const earnings = view.earnings;

  const qualified =
    view.member.qualifyingPersonalRecruits;

  const bonusAwards = view.awards.filter(
    award =>
      award.kind === "bonus"
  );

  const totalsCentsByStatus = {
    held: 0,
    available: 0,
    paid: 0,
  };

  let directHeldCents = 0;

  for (const award of view.awards) {
    const bucket =
      award.status === "paid"
        ? "paid"
        : award.eligibility?.eligible
          ? "available"
          : "held";

    if (award.kind === "bonus") {
      totalsCentsByStatus[bucket] = cents(
        totalsCentsByStatus[bucket] +
        cents(award.amountCents)
      );
    }

    if (
      award.kind === "direct" &&
      bucket === "held"
    ) {
      directHeldCents = cents(
        directHeldCents +
        cents(award.amountCents)
      );
    }
  }

  const summary = {
    ...baseSummary(
      direct,
      qualified
    ),

    simulated:
      true,

    rewardBasis:
      "simulated_monthly_payment",

    earnedAmount:
      cents(earnings.directCents) / 100,

    pendingAmount:
      directHeldCents / 100,

    teamEarnings:
      cents(
        earnings.secondLevelCents
      ) / 100,

    totalRecruitmentBonusEarned:
      cents(
        earnings.bonusCents
      ) / 100,

    directReferralCount:
      direct.length,

    secondLevelReferralCount:
      team.length,

    totalNetworkCount:
      direct.length + team.length,

    totalReferralEarnings:
      cents(
        earnings.directCents +
        earnings.secondLevelCents
      ) / 100,

    totalSimulatedEarnings:
      cents(
        earnings.lifetimeCents
      ) / 100,

    historicalOpeningBalance:
      null,

    historicalDirectEarnings:
      null,

    historicalTeamEarnings:
      null,

    historicalTotalReferralEarnings:
      null,

    leaderboardRank:
      null,
  };

  return {
    authenticated:
      true,

    simulated:
      true,

    simulationOnly:
      true,

    scenarioId:
      view.scenarioId,

    providerVerified:
      false,

    productionVerified:
      false,

    entitlements:
      null,

    membershipType:
      view.member.membershipType,

    isLifetimeFounder:
      false,

    teamRelationshipsPreserved:
      true,

    referralLinkReady:
      false,

    member:
      memberPayload(
        row,
        context.entitlements,
        "",
        view
      ),

    summary,

    simulation:
      view,

    recruitmentBonus: {
      memberId:
        row.id,

      simulated:
        true,

      qualifyingPersonalRecruits:
        qualified,

      personalRecruitsPerMilestone:
        MILESTONE,

      bonusCentsPerMilestone:
        Math.round(BONUS * 100),

      earnedMilestones:
        bonusAwards.length,

      totalsCentsByStatus,

      payoutRequirements: {
        requiresSeparatePayoutVerification:
          true,
      },
    },

    tower:
      tower(direct),

    referrals:
      direct,

    teamReferrals:
      team,

    leaderboard:
      [],

    leaderboardBasis:
      "simulation_member_scope",

    leaderboardAvailable:
      false,

    leaderboardScope:
      "simulation_member_scope",

    historicalLeaderboard:
      [],

    historicalLeaderboardStatus:
      "unavailable",

    historicalLeaderboardBasis:
      "legacy_opening_balance_total",

    fetchedAt:
      new Date(now()).toISOString(),
  };
}


/* ============================================================================
   REFERRAL TOWER API HANDLER
============================================================================ */

export function createReferralTowerHandler({
  env = process.env,

  authenticate = null,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getOverview = loadReferralOverview,

  verifyTesting = () =>
    requireTestingEnvironment({
      env,
    }),

  now = () => Date.now(),
} = {}) {
  return async function handler(
    req,
    res
  ) {
    /* ======================================================================
       PRIVATE RESPONSE AND CACHE PROTECTION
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


    /* ======================================================================
       REQUEST METHOD
    ====================================================================== */

    if (req.method !== "GET") {
      return methodNotAllowed(
        res,
        ["GET"],
        "Method not allowed. Use GET."
      );
    }

    try {
      logRequestStart(req, {
        scope:
          "portal_referral_tower",
      });


      /* ====================================================================
         TESTING CENTER AUTHENTICATION
      ==================================================================== */

      const testing = await getTestingMemberView(
        req,
        {
          env,
          verifyTesting,
          now,
        }
      );

      if (testing) {
        return ok(
          res,

          testingPayload(
            testing,
            now
          ),

          "Testing referral tower loaded."
        );
      }


      /* ====================================================================
         PRODUCTION DATABASE CONNECTION
      ==================================================================== */

      const client = await getClient();


      /* ====================================================================
         AUTHENTICATED MEMBER
      ==================================================================== */

      const verify =
        authenticate ||
        createMemberEntitlements({
          env,

          getClient:
            async () => client,

          now,
        }).getAuthenticatedMember;

      const context = await verify(req);

      const entitlements =
        context?.entitlements;


      /* ====================================================================
         VALIDATE MEMBER ENTITLEMENTS
      ==================================================================== */

      if (
        !context?.member?.id ||
        !object(entitlements) ||
        ![
          "regular",
          "founder",
        ].includes(
          entitlements.membershipType
        ) ||
        [
          "canAccessPortal",
          "canRecruit",
          "membershipActive",
          "isLifetimeFounder",
          "requiresMonthlyPayment",
        ].some(
          key =>
            typeof entitlements[key] !==
            "boolean"
        )
      ) {
        throw unavailable();
      }


      /* ====================================================================
         MEMBERSHIP ACCESS
      ==================================================================== */

      if (
        !entitlements.canAccessPortal ||
        !entitlements.canRecruit ||
        !entitlements.membershipActive ||
        (
          entitlements.membershipType ===
            "founder" &&
          !entitlements.isLifetimeFounder
        )
      ) {
        const founder =
          entitlements.membershipType ===
          "founder";

        const requiresPayment =
          !founder &&
          entitlements.canAccessPortal &&
          entitlements.requiresMonthlyPayment &&
          !entitlements.membershipActive;

        return forbidden(
          res,

          "Your membership does not currently allow referral tower access.",

          {
            authenticated:
              true,

            requiresPayment,

            requires_payment:
              requiresPayment,

            teamRelationshipsPreserved:
              true,

            redirectTo:
              founder
                ? "/founders.html"
                : "/signup.html?status=payment_required",
          }
        );
      }


      /* ====================================================================
         LOAD AUTHENTICATED MEMBER RECORD

         Always use the server-authenticated member ID.
      ==================================================================== */

      const row = await read(
        client
          .from("signups")
          .select("*")
          .eq(
            "id",
            context.member.id
          )
          .maybeSingle()
      );

      if (
        row?.id !== context.member.id
      ) {
        throw unavailable();
      }


      /* ====================================================================
         PREVENT TESTING ACCOUNTS FROM USING PRODUCTION DATA
      ==================================================================== */

      if (
        status(row.source) ===
          "testing-center" ||
        status(row.email).endsWith(
          "@cardleo-test.invalid"
        )
      ) {
        return res.status(403).json({
          ok:
            false,

          success:
            false,

          code:
            "TESTING_MEMBER_UNAVAILABLE",

          message:
            "This testing account is unavailable.",
        });
      }


      /* ====================================================================
         VERIFY CURRENT ACCOUNT STATE
      ==================================================================== */

      for (
        const key of [
          "status",
          "payment_status",
          "membership_status",
          "approval_status",
          "account_status",
        ]
      ) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          throw unavailable();
        }
      }


      /* ====================================================================
         VERIFIED FOUNDER MEMBERSHIP
      ==================================================================== */

      const member =
        entitlements.membershipType ===
        "founder"
          ? {
              ...row,

              state:
                entitlements.founderState,

              status:
                "active",

              payment_status:
                "paid",

              membership_status:
                "active",
            }
          : row;


      /* ====================================================================
         LOAD VERIFIED PERSONAL REFERRAL OVERVIEW
      ==================================================================== */

      const overview = await verifiedOverview(
        getOverview,

        member,

        entitlements
      );


      /* ====================================================================
         LOAD PRIVATE TWO-LEVEL LEADERBOARD

         The verified overview must be available before loading
         the member's private network.
      ==================================================================== */

      const board = await leaderboard(
        client,

        member,

        overview
      );


      /* ====================================================================
         BUILD PRIVATE REFERRAL TOWER RESPONSE
      ==================================================================== */

      const payload = productionPayload(
        member,

        entitlements,

        overview,

        board,

        env,

        now
      );


      /* ====================================================================
         SUCCESS LOG
      ==================================================================== */

      logRequestSuccess(req, {
        scope:
          "portal_referral_tower",

        memberId:
          member.id,

        totalReferrals:
          payload.summary.totalReferrals,

        networkCount:
          payload.summary.totalNetworkCount,

        leaderboardScope:
          "private_two_level_network",
      });


      /* ====================================================================
         SUCCESS RESPONSE
      ==================================================================== */

      return ok(
        res,

        payload,

        "Referral tower loaded successfully."
      );

    } catch (error) {
      const http = Number(
        error?.status
      );


      /* ====================================================================
         UNAUTHENTICATED REQUEST
      ==================================================================== */

      if (http === 401) {
        return unauthorized(
          res,

          "Please sign in to view your referral tower."
        );
      }


      /* ====================================================================
         ACCESS DENIED OR VERIFICATION FAILURE
      ==================================================================== */

      if (
        [403, 503].includes(http)
      ) {
        return res.status(http).json({
          ok:
            false,

          success:
            false,

          code:
            text(error.code) ||
            "REFERRAL_TOWER_UNAVAILABLE",

          message:
            http === 403
              ? "Your membership does not allow this request."
              : "Unable to verify your referral tower right now. Please try again.",
        });
      }


      /* ====================================================================
         UNEXPECTED ERROR
      ==================================================================== */

      logRequestError(
        req,

        {
          code:
            "REFERRAL_TOWER_FAILED",
        },

        {
          scope:
            "portal_referral_tower_unexpected",
        }
      );

      return serverError(
        res,

        "Failed to load referral tower."
      );
    }
  };
}


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default createReferralTowerHandler();