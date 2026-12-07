/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 135 — api/portal/referral-tower.js
 * ============================================================================
 *
 * REFERRAL TOWER API
 *
 * GET /api/portal/referral-tower
 *
 * Supports regular members, lifetime founders and registered
 * Testing Center accounts.
 *
 * ============================================================================
 */

import {
  createMemberEntitlements
} from "../../lib/member-entitlements.js";

import {
  getReferralOverview as loadReferralOverview,
  buildReferralUrl
} from "../../lib/referrals.js";

import {
  getTestingMemberView
} from "../auth/me.js";

import {
  requireTestingEnvironment
} from "../../lib/testing-config.js";

import {
  PROGRAM_RULES
} from "../../lib/program-rules.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore
} from "../../lib/responses.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError
} from "../../lib/logger.js";

/* ==========================================================================
   PROGRAM CONSTANTS
============================================================================ */

const MAX_FLOORS = 12;

const DIRECT_AMOUNT =
  PROGRAM_RULES.monthlyAllocation.directReferralCents / 100;

const MILESTONE =
  PROGRAM_RULES.referral.personalRecruitsPerMilestone;

const BONUS =
  PROGRAM_RULES.referral.bonusCentsPerMilestone / 100;

const ACTIVE = new Set([
  "active",
  "approved",
  "invited"
]);

/* ==========================================================================
   NORMALIZATION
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
  value &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const displayName = row =>
  text(row.full_name) ||
  [
    text(row.first_name),
    text(row.last_name)
  ].filter(Boolean).join(" ");

/* ==========================================================================
   ERROR HANDLING
============================================================================ */

function unavailable() {
  return Object.assign(
    new Error(
      "Verified referral tower data is unavailable."
    ),
    {
      status: 503,
      code: "REFERRAL_TOWER_UNAVAILABLE"
    }
  );
}

/* ==========================================================================
   FINANCIAL AMOUNT VALIDATION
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
      value * 100 -
      Math.round(value * 100)
    ) > 0.000001
  ) {
    throw unavailable();
  }

  return Math.round(value * 100) / 100;
}

/* ==========================================================================
   DATABASE READ
============================================================================ */

async function read(query) {
  const result =
    await query.abortSignal(
      AbortSignal.timeout(8000)
    );

  if (result.error) {
    throw unavailable();
  }

  return result.data;
}

/* ==========================================================================
   PAGINATED DATABASE READ
============================================================================ */

async function readAll(build) {
  const rows = [];

  for (
    let offset = 0;
    offset <= 100000;
    offset += 500
  ) {
    const page =
      await read(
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

/* ==========================================================================
   HISTORICAL OPENING BALANCES
============================================================================ */

async function historicalBalances(client) {
  try {
    const rows = await readAll(
      () =>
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
          .order("signup_id")
    );

    const balances = new Map();

    for (const row of rows) {
      const id =
        text(row.signup_id);

      const direct =
        cents(row.direct_cents);

      const team =
        cents(row.team_cents);

      const total =
        cents(row.total_cents);

      if (
        !id ||
        balances.has(id) ||
        row.currency !== "usd" ||
        row.source !== "legacy_signup_records" ||
        ![
          "pending_review",
          "reconciled"
        ].includes(row.reconciliation_status) ||
        !Number.isSafeInteger(direct + team) ||
        direct + team !== total
      ) {
        throw unavailable();
      }

      balances.set(id, {
        status:
          "recorded",

        historicalDirectEarnings:
          direct / 100,

        historicalTeamEarnings:
          team / 100,

        historicalTotalReferralEarnings:
          total / 100,

        reconciliationStatus:
          row.reconciliation_status,

        historicalOnly:
          true,

        payoutEligible:
          null
      });
    }

    return {
      status: "available",
      balances
    };
  } catch {
    return {
      status: "unavailable",
      balances: new Map()
    };
  }
}

/* ==========================================================================
   HISTORICAL MEMBER FIELDS
============================================================================ */

function historicalFields(history, id) {
  return (
    history.balances.get(id) ||
    {
      status:
        history.status === "available"
          ? "not_recorded"
          : "unavailable",

      historicalDirectEarnings:
        null,

      historicalTeamEarnings:
        null,

      historicalTotalReferralEarnings:
        null,

      reconciliationStatus:
        null,

      historicalOnly:
        true,

      payoutEligible:
        null
    }
  );
}

/* ==========================================================================
   PERSONAL REFERRAL LINK
============================================================================ */

function referralLink(member, env) {
  const code =
    text(member.referral_code);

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
        origin: url.origin
      }
    );
  } catch {
    throw unavailable();
  }
}

/* ==========================================================================
   REFERRAL MEMBER MAPPING
============================================================================ */

function mapReferral(row) {
  const state = status(
    row.accountStatus ||
    row.status ||
    "pending"
  );

  const approved =
    ACTIVE.has(state);

  return {
    id:
      row.recruited_signup_id,

    name:
      displayName(row) ||
      "New Member",

    email:
      row.email || "",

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
      safeDate(row.created_at)
  };
}

/* ==========================================================================
   BUILD REFERRAL TOWER FLOORS
============================================================================ */

function towerFloors(referrals) {
  const visible =
    [...referrals]
      .sort(
        (a, b) =>
          (Date.parse(a.joinedAt) || 0) -
          (Date.parse(b.joinedAt) || 0)
      )
      .slice(0, MAX_FLOORS);

  return Array.from(
    {
      length: MAX_FLOORS
    },
    (_, index) => {
      const referral =
        visible[index];

      if (!referral) {
        return {
          floor:
            index + 1,

          filled:
            false,

          state:
            "empty",

          label:
            "Open floor",

          amount:
            0
        };
      }

      return {
        floor:
          index + 1,

        filled:
          true,

        state:
          referral.approved
            ? "registered"
            : referral.pending
              ? "pending"
              : "closed",

        registered:
          true,

        earningsVerifiedForThisFloor:
          false,

        label:
          referral.name,

        amount:
          null,

        referral
      };
    }
  );
}

/* ==========================================================================
   PRODUCTION LEADERBOARD
============================================================================ */

async function leaderboard(client) {
  const [
    links,
    awards,
    qualified,
    history
  ] = await Promise.all([
    readAll(
      () =>
        client
          .from("clr_referral_links")
          .select(
            "referrer_signup_id," +
            "recruited_signup_id"
          )
          .order("recruited_signup_id")
    ),

    readAll(
      () =>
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
          .eq("award_kind", "direct")
          .order("id")
    ),

    readAll(
      () =>
        client
          .from("clr_recruit_qualifications")
          .select(
            "recruited_signup_id," +
            "referrer_signup_id," +
            "status"
          )
          .eq("status", "qualified")
          .order("recruited_signup_id")
    ),

    historicalBalances(client)
  ]);

  const groups =
    new Map();

  const parents =
    new Map();

  const seenQualified =
    new Set();

  const seenAwards =
    new Set();

  /* ------------------------------------------------------------------------
     MEMBER LEADERBOARD GROUP
  ------------------------------------------------------------------------ */

  function group(id) {
    if (!id) {
      throw unavailable();
    }

    if (!groups.has(id)) {
      groups.set(id, {
        memberId:
          id,

        totalReferrals:
          0,

        approvedReferrals:
          0,

        pendingReferrals:
          0,

        earnedCents:
          0,

        heldCents:
          0
      });
    }

    return groups.get(id);
  }

  /* ------------------------------------------------------------------------
     COUNT REFERRAL RELATIONSHIPS
  ------------------------------------------------------------------------ */

  for (const link of links) {
    const sponsor =
      text(link.referrer_signup_id);

    const recruit =
      text(link.recruited_signup_id);

    if (
      !sponsor ||
      !recruit ||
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
     COUNT QUALIFIED RECRUITS
  ------------------------------------------------------------------------ */

  for (const qualification of qualified) {
    if (
      qualification.status !== "qualified" ||

      parents.get(
        qualification.recruited_signup_id
      ) !== qualification.referrer_signup_id ||

      seenQualified.has(
        qualification.recruited_signup_id
      )
    ) {
      throw unavailable();
    }

    seenQualified.add(
      qualification.recruited_signup_id
    );

    group(
      qualification.referrer_signup_id
    ).approvedReferrals++;
  }

  /* ------------------------------------------------------------------------
     COUNT VERIFIED REWARD AWARDS
  ------------------------------------------------------------------------ */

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

    const amount =
      cents(award.amount_cents);

    if (award.status === "reversed") {
      continue;
    }

    const entry =
      group(
        text(award.recipient_signup_id)
      );

    entry.earnedCents =
      cents(
        entry.earnedCents +
        amount
      );

    if (award.status === "held") {
      entry.heldCents =
        cents(
          entry.heldCents +
          amount
        );
    }
  }

  /* ------------------------------------------------------------------------
     RANK LEADERBOARD MEMBERS
  ------------------------------------------------------------------------ */

  const ranked =
    [...groups.values()]
      .map(entry => ({
        ...entry,

        pendingReferrals:
          Math.max(
            0,
            entry.totalReferrals -
            entry.approvedReferrals
          )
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
      .map(
        (entry, index) => ({
          ...entry,

          rank:
            index + 1
        })
      );

  const top =
    ranked.slice(0, 10);

  /* ------------------------------------------------------------------------
     HISTORICAL LEADERBOARD RANKINGS
  ------------------------------------------------------------------------ */

  const historicalTop =
    [...history.balances.entries()]
      .filter(
        ([, balance]) =>
          balance.historicalTotalReferralEarnings > 0
      )
      .sort(
        ([aId, a], [bId, b]) =>
          b.historicalTotalReferralEarnings -
          a.historicalTotalReferralEarnings ||

          aId.localeCompare(bId)
      )
      .slice(0, 10);

  /* ------------------------------------------------------------------------
     RETRIEVE MEMBER DISPLAY NAMES
  ------------------------------------------------------------------------ */

  const ids = [
    ...new Set([
      ...top.map(
        row => row.memberId
      ),

      ...historicalTop.map(
        ([id]) => id
      )
    ])
  ];

  const names =
    ids.length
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

  const namesById =
    new Map(
      names.map(
        row => [
          row.id,
          displayName(row)
        ]
      )
    );

  if (
    top.some(
      row =>
        !namesById.has(row.memberId)
    )
  ) {
    throw unavailable();
  }

  /* ------------------------------------------------------------------------
     LEADERBOARD RESPONSE
  ------------------------------------------------------------------------ */

  return {
    ranked,

    history,

    historicalRows:
      historicalTop
        .filter(
          ([id]) =>
            namesById.has(id)
        )
        .map(
          ([id, balance], index) => ({
            rank:
              index + 1,

            referralName:
              namesById.get(id) ||
              "Card Leo Member",

            ...balance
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
            true
        })
      )
  };
}

/* ==========================================================================
   VERIFIED REFERRAL OVERVIEW
============================================================================ */

async function verifiedOverview(
  getOverview,
  member,
  entitlements
) {
  const data =
    await getOverview({
      memberId: member.id
    });

  if (
    data?.memberId !== member.id ||
    data.canRecruit !== true ||
    data.membershipType !== entitlements.membershipType ||
    !Array.isArray(data.referrals) ||
    data.recruitmentBonus?.memberId !== member.id ||
    status(data.referralCode) !==
      status(member.referral_code)
  ) {
    throw unavailable();
  }

  const seen =
    new Set();

  const parents =
    new Set(
      data.referrals
        .filter(
          row =>
            row.relationship === "direct"
        )
        .map(
          row =>
            row.recruited_signup_id
        )
    );

  for (const row of data.referrals) {
    const child =
      text(row.recruited_signup_id);

    if (
      !child ||
      child === member.id ||
      seen.has(child) ||

      ![
        "direct",
        "team"
      ].includes(row.relationship) ||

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

  for (
    const key of [
      "directEarnings",
      "teamEarnings",
      "totalRecruitmentBonusEarned"
    ]
  ) {
    recordedMoney(
      data.summary?.[key]
    );
  }

  return data;
}

/* ==========================================================================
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

  const next =
    qualified === null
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
        : next - qualified
  };
}

/* ==========================================================================
   REFERRAL TOWER MEMBER PROFILE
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
            simulated:
              true,

            simulatedMembershipStatus:
              simulation.member.benefitsActive
                ? "active"
                : simulation.member.missedPeriods.length
                  ? "suspended"
                  : "pending",

            simulatedLifetimeFounder:
              simulation.member.lifetimeFounder
          }
        : {}
    )
  };
}

/* ==========================================================================
   REFERRAL TOWER SUMMARY
============================================================================ */

function baseSummary(referrals, qualified) {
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
      true
  };
}

/* ==========================================================================
   TOWER ASSET AND FLOORS
============================================================================ */

function tower(referrals) {
  return {
    lionsAsset:
      "/assets/cardleo-lions-white-gold.png",

    floors:
      towerFloors(referrals)
  };
}

/* ==========================================================================
   PRODUCTION MEMBER RESPONSE
============================================================================ */

function productionPayload(
  row,
  entitlements,
  overview,
  board,
  env,
  now
) {
  const referrals =
    overview.referrals
      .filter(
        row =>
          row.relationship === "direct"
      )
      .map(mapReferral);

  const earnedAmount =
    recordedMoney(
      overview.summary.directEarnings
    );

  const ownRank =
    board.ranked.find(
      row =>
        row.memberId === row.id
    );

  /*
   * Resolve the authenticated member's ranking.
   */

  const memberRank =
    board.ranked.find(
      entry =>
        entry.memberId === row.id
    );

  if (
    (memberRank?.earnedCents || 0) !==
    Math.round(earnedAmount * 100)
  ) {
    throw unavailable();
  }

  const link =
    referralLink(row, env);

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
        true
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
        overview.recruitmentBonus.qualifyingPersonalRecruits
      ),

      earnedAmount,

      pendingAmount:
        (memberRank?.heldCents || 0) / 100,

      historicalOpeningBalance:
        overview.summary.historicalOpeningBalance ??
        null,

      historicalDirectEarnings:
        overview.summary.historicalDirectEarnings ??
        null,

      historicalTeamEarnings:
        overview.summary.historicalTeamEarnings ??
        null,

      historicalTotalReferralEarnings:
        overview.summary.historicalTotalReferralEarnings ??
        null,

      teamEarnings:
        recordedMoney(
          overview.summary.teamEarnings
        ),

      totalRecruitmentBonusEarned:
        recordedMoney(
          overview.summary.totalRecruitmentBonusEarned
        ),

      leaderboardRank:
        memberRank?.rank || null
    },

    recruitmentBonus:
      overview.recruitmentBonus,

    tower:
      tower(referrals),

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
      new Date(now()).toISOString()
  };
}

/* ==========================================================================
   TESTING CENTER REFERRAL MAPPING
============================================================================ */

function simulationReferral(member, relationship) {
  const state =
    member.benefitsActive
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
        member.lastName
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
      member.membershipType
  };
}

/* ==========================================================================
   TESTING CENTER REFERRAL TOWER
============================================================================ */

function testingPayload(
  {
    row,
    context,
    view
  },
  now
) {
  /* ------------------------------------------------------------------------
     DIRECT AND SECOND-LEVEL REFERRALS
  ------------------------------------------------------------------------ */

  const direct =
    view.directReferrals.map(
      member =>
        simulationReferral(
          member,
          "direct"
        )
    );

  const team =
    view.teamReferrals.map(
      member =>
        simulationReferral(
          member,
          "team"
        )
    );

  /* ------------------------------------------------------------------------
     VERIFIED SCENARIO EARNINGS
  ------------------------------------------------------------------------ */

  const earnings =
    view.earnings;

  const qualified =
    view.member.qualifyingPersonalRecruits;

  const bonusAwards =
    view.awards.filter(
      award =>
        award.kind === "bonus"
    );

  const totalsCentsByStatus = {
    held: 0,
    available: 0,
    paid: 0
  };

  let directHeldCents = 0;

  /* ------------------------------------------------------------------------
     SIMULATED AWARD STATUS
  ------------------------------------------------------------------------ */

  for (const award of view.awards) {
    const bucket =
      award.status === "paid"
        ? "paid"
        : award.eligibility?.eligible
          ? "available"
          : "held";

    if (award.kind === "bonus") {
      totalsCentsByStatus[bucket] =
        cents(
          totalsCentsByStatus[bucket] +
          cents(award.amountCents)
        );
    }

    if (
      award.kind === "direct" &&
      bucket === "held"
    ) {
      directHeldCents =
        cents(
          directHeldCents +
          cents(award.amountCents)
        );
    }
  }

  /* ------------------------------------------------------------------------
     SIMULATED REFERRAL SUMMARY
  ------------------------------------------------------------------------ */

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
      cents(earnings.secondLevelCents) / 100,

    totalRecruitmentBonusEarned:
      cents(earnings.bonusCents) / 100,

    directReferralCount:
      direct.length,

    secondLevelReferralCount:
      team.length,

    totalNetworkCount:
      direct.length +
      team.length,

    totalReferralEarnings:
      cents(
        earnings.directCents +
        earnings.secondLevelCents
      ) / 100,

    totalSimulatedEarnings:
      cents(earnings.lifetimeCents) / 100,

    historicalOpeningBalance:
      null,

    historicalDirectEarnings:
      null,

    historicalTeamEarnings:
      null,

    historicalTotalReferralEarnings:
      null,

    leaderboardRank:
      null
  };

  /* ------------------------------------------------------------------------
     SIMULATED REFERRAL TOWER RESPONSE
  ------------------------------------------------------------------------ */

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

    /* --------------------------------------------------------------------
       RECRUITMENT BONUS
    -------------------------------------------------------------------- */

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
          true
      }
    },

    /* --------------------------------------------------------------------
       REFERRAL TOWER
    -------------------------------------------------------------------- */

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

    historicalLeaderboard:
      [],

    historicalLeaderboardStatus:
      "unavailable",

    historicalLeaderboardBasis:
      "legacy_opening_balance_total",

    fetchedAt:
      new Date(now()).toISOString()
  };
}

/* ==========================================================================
   MAIN REFERRAL TOWER HANDLER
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

  getOverview =
    loadReferralOverview,

  verifyTesting = () =>
    requireTestingEnvironment({ env }),

  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    /* --------------------------------------------------------------------
       RESPONSE HEADERS
    -------------------------------------------------------------------- */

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

    /* --------------------------------------------------------------------
       REQUEST METHOD
    -------------------------------------------------------------------- */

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
          "portal_referral_tower"
      });

      /* ==================================================================
         TESTING CENTER MEMBER
      ================================================================== */

      const testing =
        await getTestingMemberView(
          req,

          {
            env,

            verifyTesting,

            now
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

      /* ==================================================================
         PRODUCTION MEMBER AUTHENTICATION
      ================================================================== */

      const client =
        await getClient();

      const verify =
        authenticate ||
        createMemberEntitlements({
          env,

          getClient:
            async () => client,

          now
        }).getAuthenticatedMember;

      const context =
        await verify(req);

      const entitlements =
        context?.entitlements;

      /* ------------------------------------------------------------------
         ENTITLEMENT VALIDATION
      ------------------------------------------------------------------ */

      if (
        !context?.member?.id ||
        !object(entitlements) ||

        ![
          "regular",
          "founder"
        ].includes(
          entitlements.membershipType
        ) ||

        [
          "canAccessPortal",
          "canRecruit",
          "membershipActive",
          "isLifetimeFounder",
          "requiresMonthlyPayment"
        ].some(
          key =>
            typeof entitlements[key] !==
            "boolean"
        )
      ) {
        throw unavailable();
      }

      /* ------------------------------------------------------------------
         MEMBERSHIP ACCESS CONTROL
      ------------------------------------------------------------------ */

      if (
        !entitlements.canAccessPortal ||
        !entitlements.canRecruit ||
        !entitlements.membershipActive ||

        (
          entitlements.membershipType === "founder" &&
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
                : "/signup.html?status=payment_required"
          }
        );
      }

      /* ==================================================================
         LOAD AUTHENTICATED MEMBER
      ================================================================== */

      const row =
        await read(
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

      /* ------------------------------------------------------------------
         TESTING ACCOUNT RESTRICTIONS
      ------------------------------------------------------------------ */

      if (
        status(row.source) === "testing-center" ||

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
            "This testing account is unavailable."
        });
      }

      /* ------------------------------------------------------------------
         VERIFY MEMBERSHIP SNAPSHOT
      ------------------------------------------------------------------ */

      for (
        const key of [
          "status",
          "payment_status",
          "membership_status",
          "approval_status",
          "account_status"
        ]
      ) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          throw unavailable();
        }
      }

      /* ------------------------------------------------------------------
         LIFETIME FOUNDER DISPLAY
      ------------------------------------------------------------------ */

      const member =
        entitlements.membershipType === "founder"
          ? {
              ...row,

              state:
                entitlements.founderState,

              status:
                "active",

              payment_status:
                "paid",

              membership_status:
                "active"
            }
          : row;

      /* ==================================================================
         LOAD REFERRAL OVERVIEW AND LEADERBOARD
      ================================================================== */

      const [
        overview,
        board
      ] = await Promise.all([
        verifiedOverview(
          getOverview,
          member,
          entitlements
        ),

        leaderboard(client)
      ]);

      /* ==================================================================
         BUILD REFERRAL TOWER RESPONSE
      ================================================================== */

      const payload =
        productionPayload(
          member,
          entitlements,
          overview,
          board,
          env,
          now
        );

      /* ------------------------------------------------------------------
         SUCCESS LOG
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope:
          "portal_referral_tower",

        memberId:
          member.id,

        totalReferrals:
          payload.summary.totalReferrals
      });

      return ok(
        res,

        payload,

        "Referral tower loaded successfully."
      );
    } catch (error) {
      /* ==================================================================
         ERROR HANDLING
      ================================================================== */

      const http =
        Number(error?.status);

      if (http === 401) {
        return unauthorized(
          res,

          "Please sign in to view your referral tower."
        );
      }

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
              : "Unable to verify your referral tower right now. Please try again."
        });
      }

      logRequestError(
        req,

        {
          code:
            "REFERRAL_TOWER_FAILED"
        },

        {
          scope:
            "portal_referral_tower_unexpected"
        }
      );

      return serverError(
        res,

        "Failed to load referral tower."
      );
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createReferralTowerHandler();