/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 136 — api/portal/referrals.js
 * ============================================================================
 *
 * MEMBER REFERRAL NETWORK API
 *
 * GET /api/portal/referrals
 *
 * Supports:
 *
 * - Regular memberships
 * - Lifetime founder memberships
 * - Testing Center memberships
 * - Direct referral networks
 * - Second-level referral networks
 * - Multiple referrals per member
 * - Recorded referral earnings
 * - Simulated referral earnings
 * - $100 recruitment bonus milestones
 * - Referral sharing
 * - Referral filtering
 * - Historical referral records
 *
 * ============================================================================
 */

import {
  createMemberEntitlements
} from "../../lib/member-entitlements.js";

import {
  getReferralOverview as loadReferralOverview,
  buildReferralUrl,
  buildReferralShareMessage,
  DIRECT_REFERRAL_REWARD,
  TEAM_REFERRAL_REWARD,
  normalizeText,
  normalizeStatus,
  titleCase,
  isMemberApproved,
  isMemberPaid,
  isReferralApproved,
  isReferralPending,
  getReferredMemberId,
  money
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
  clearAuthCookies
} from "../../lib/cookies.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError
} from "../../lib/logger.js";

/* ==========================================================================
   CONFIGURATION
============================================================================ */

const DEFAULT_LIMIT = 50;

const MAX_LIMIT = 100;

const VALID_STATUSES = [
  "all",
  "invited",
  "opened",
  "registered",
  "pending",
  "payment_pending",
  "pending_payment",
  "activated",
  "approved",
  "active",
  "reward_pending",
  "rewarded",
  "expired",
  "cancelled",
  "denied",
  "failed",
  "suspended"
];

const TERMINAL = new Set([
  "expired",
  "cancelled",
  "denied",
  "failed"
]);

const CONVERTED = new Set([
  "registered",
  "activated",
  "approved",
  "active",
  "reward_pending",
  "rewarded"
]);

const PROGRESS = {
  invited: 15,
  opened: 30,
  registered: 55,
  pending: 55,
  payment_pending: 60,
  pending_payment: 60,
  activated: 80,
  approved: 90,
  active: 90,
  reward_pending: 95,
  rewarded: 100
};

const TONES = {
  invited: "neutral",
  opened: "info",
  registered: "info",
  pending: "warning",
  payment_pending: "warning",
  pending_payment: "warning",
  activated: "success",
  approved: "success",
  active: "success",
  reward_pending: "warning",
  rewarded: "success",
  expired: "muted",
  cancelled: "danger",
  denied: "danger",
  failed: "danger",
  suspended: "warning"
};

/* ==========================================================================
   NORMALIZATION
============================================================================ */

const text = normalizeText;

const status = normalizeStatus;

const object = value =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const safeDate = value =>
  value &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const name = row =>
  text(row.full_name) ||
  [
    text(row.first_name),
    text(row.last_name)
  ].filter(Boolean).join(" ") ||
  "Card Leo Member";

const sortLatest = rows =>
  [...rows].sort(
    (a, b) =>
      (Date.parse(b.occurredAt) || 0) -
      (Date.parse(a.occurredAt) || 0) ||
      String(a.id).localeCompare(
        String(b.id)
      )
  );

/* ==========================================================================
   SERVICE ERRORS
============================================================================ */

const unavailable = () =>
  Object.assign(
    new Error(
      "Verified referral information is unavailable."
    ),
    {
      status: 503,
      code: "REFERRAL_SERVICE_UNAVAILABLE"
    }
  );

/* ==========================================================================
   FINANCIAL VALIDATION
============================================================================ */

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

  return money(value);
}

/* ==========================================================================
   SENSITIVE INFORMATION REDACTION
============================================================================ */

function redact(value) {
  if (Array.isArray(value)) {
    return value.map(redact);
  }

  if (!object(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(
      ([key, child]) => [
        key,

        /token|password|secret|authorization|cookie|api[-_]?key|payload|response|headers/i.test(key)
          ? "[REDACTED]"
          : redact(child)
      ]
    )
  );
}

/* ==========================================================================
   PERSONAL REFERRAL URL
============================================================================ */

function referralUrl(row, env) {
  if (!text(row.referral_code)) {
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
      row.referral_code,
      {
        origin: url.origin
      }
    );
  } catch {
    throw unavailable();
  }
}

/* ==========================================================================
   MEMBER PROFILE
============================================================================ */

function memberPayload(
  row,
  entitlements,
  url,
  view = null
) {
  const type =
    view?.member.membershipType ||
    entitlements.membershipType;

  const tier =
    status(row.tier) ||
    "core";

  return {
    /* --------------------------------------------------------------------
       MEMBER IDENTITY
    -------------------------------------------------------------------- */

    id: row.id,

    signupId: row.id,

    portalUserId:
      row.portal_user_id || null,

    email:
      row.email || null,

    firstName:
      row.first_name || "",

    lastName:
      row.last_name || "",

    fullName:
      name(row),

    name:
      name(row),

    phone:
      row.phone || "",

    city:
      row.city || "",

    state:
      row.state || "",

    interest:
      row.interest || "",

    /* --------------------------------------------------------------------
       ACCOUNT STATUS
    -------------------------------------------------------------------- */

    status:
      row.status || "",

    paymentStatus:
      row.payment_status || "",

    membershipStatus:
      row.membership_status || "",

    approvalStatus:
      row.approval_status || "",

    paid:
      !view && isMemberPaid(row),

    approved:
      !view && isMemberApproved(row),

    tier,

    tierLabel:
      titleCase(tier),

    /* --------------------------------------------------------------------
       REFERRAL IDENTITY
    -------------------------------------------------------------------- */

    referralCode:
      text(row.referral_code),

    referralLink:
      url,

    referralUrl:
      url,

    personalReferralUrl:
      url,

    referredBy:
      row.referred_by ||
      row.referrer_code ||
      row.sponsor_code ||
      null,

    /* --------------------------------------------------------------------
       PORTAL ACCESS
    -------------------------------------------------------------------- */

    portalLoginUrl:
      "/portal/index.html",

    portalAccess:
      true,

    emailVerified:
      Boolean(row.email_verified),

    emailVerifiedAt:
      row.email_verified_at || null,

    /* --------------------------------------------------------------------
       ACCESS PERKS
    -------------------------------------------------------------------- */

    accessMemberIdentifier:
      view
        ? null
        : row.access_member_identifier || null,

    accessMemberStatus:
      view
        ? null
        : row.access_member_status || null,

    accessPerksReady:
      !view &&
      Boolean(row.access_perks_ready),

    /* --------------------------------------------------------------------
       TIMESTAMPS
    -------------------------------------------------------------------- */

    createdAt:
      safeDate(row.created_at),

    updatedAt:
      safeDate(row.updated_at),

    role:
      "member",

    /* --------------------------------------------------------------------
       VERIFIED ENTITLEMENTS
    -------------------------------------------------------------------- */

    entitlements:
      view
        ? null
        : {
            ...entitlements,

            payoutEligible:
              null,

            requiresPayoutChecks:
              true
          },

    membershipType:
      type,

    isLifetimeFounder:
      !view &&
      entitlements.isLifetimeFounder === true,

    founderState:
      view
        ? null
        : entitlements.founderState || null,

    founderSeatNumber:
      view
        ? null
        : entitlements.founderSeatNumber || null,

    monthlyFeeAmount:
      type === "founder"
        ? 0
        : 20,

    activationFeeAmount:
      type === "founder"
        ? 0
        : 25,

    /* --------------------------------------------------------------------
       TESTING CENTER ACCOUNT
    -------------------------------------------------------------------- */

    simulated:
      Boolean(view),

    ...(
      view
        ? {
            scenarioId:
              view.scenarioId,

            simulationOnly:
              true,

            simulatedLifetimeFounder:
              view.member.lifetimeFounder,

            simulatedMembershipStatus:
              view.member.benefitsActive
                ? "active"
                : view.member.missedPeriods.length
                  ? "suspended"
                  : "pending"
          }
        : {}
    )
  };
}

/* ==========================================================================
   MAP REFERRAL RELATIONSHIP
============================================================================ */

function mapReferral(
  row,
  owner,
  simulated = false
) {
  const relationship =
    row.relationship;

  const direct =
    relationship === "direct";

  const original =
    status(
      row.status ||
      row.referral_status ||
      "registered"
    );

  const referred = {
    id:
      row.recruited_signup_id,

    status:
      row.accountStatus,

    payment_status:
      row.payment_status,

    membership_status:
      row.membership_status
  };

  const paid =
    simulated
      ? row.simulatedActive === true
      : isMemberPaid(referred);

  const approvedMember =
    simulated
      ? row.simulatedActive === true
      : isMemberApproved(referred);

  const state =
    simulated
      ? original
      : (
          ["rewarded", "reward_pending"].includes(original) ||
          TERMINAL.has(original)
            ? original
            : paid && approvedMember
              ? "approved"
              : original === "opened"
                ? "opened"
                : "registered"
        );

  const approved =
    simulated
      ? row.simulatedActive === true
      : isReferralApproved({
          status: state,
          referral_status: state
        });

  const pending =
    simulated
      ? !approved
      : isReferralPending({
          status: state,
          referral_status: state
        });

  const id =
    row.id ||
    row.recruited_signup_id;

  return {
    /* --------------------------------------------------------------------
       REFERRAL IDENTIFICATION
    -------------------------------------------------------------------- */

    id,

    referralId:
      id,

    referralCode:
      text(owner.referral_code),

    inviteCode:
      row.invite_code || null,

    referrerSignupId:
      row.referrer_signup_id,

    referredSignupId:
      row.recruited_signup_id,

    recruited_signup_id:
      row.recruited_signup_id,

    referrer_signup_id:
      row.referrer_signup_id,

    second_level_referrer_signup_id:
      row.second_level_referrer_signup_id || null,

    /* --------------------------------------------------------------------
       REFERRED MEMBER
    -------------------------------------------------------------------- */

    referredEmail:
      simulated
        ? null
        : row.email || null,

    referredFirstName:
      row.first_name || null,

    referredLastName:
      row.last_name || null,

    referredName:
      name(row),

    /* --------------------------------------------------------------------
       NETWORK RELATIONSHIP
    -------------------------------------------------------------------- */

    relationship,

    relationshipLevel:
      direct
        ? 1
        : 2,

    relationshipLabel:
      direct
        ? "Direct Referral"
        : "Team Referral",

    direct,

    team:
      !direct,

    approved,

    pending,

    referredMemberExists:
      true,

    referredMemberPaid:
      paid,

    referredMemberApproved:
      approvedMember,

    /* --------------------------------------------------------------------
       REFERRAL EARNINGS
    -------------------------------------------------------------------- */

    rewardTransactionId:
      null,

    rewardAmount:
      null,

    displayRewardAmount:
      null,

    rewardAmountAvailable:
      false,

    expectedRewardAmount:
      direct
        ? DIRECT_REFERRAL_REWARD
        : TEAM_REFERRAL_REWARD,

    rewardIsEstimate:
      false,

    expectedRewardIsEstimate:
      true,

    rewardLabel:
      "",

    approvalIsDisplayOnly:
      true,

    rewardBasis:
      simulated
        ? "simulated_monthly_payment"
        : "per_verified_monthly_payment",

    /* --------------------------------------------------------------------
       REFERRAL STATUS
    -------------------------------------------------------------------- */

    status:
      state,

    statusLabel:
      [
        "payment_pending",
        "pending_payment"
      ].includes(state)
        ? "Payment Pending"
        : titleCase(state),

    statusTone:
      TONES[state] || "neutral",

    progressPercent:
      PROGRESS[state] || 0,

    /* --------------------------------------------------------------------
       REFERRAL SOURCE
    -------------------------------------------------------------------- */

    source:
      row.source || null,

    sourceLabel:
      titleCase(row.source || ""),

    channel:
      row.channel || null,

    channelLabel:
      titleCase(row.channel || ""),

    notes:
      null,

    metadata:
      {},

    /* --------------------------------------------------------------------
       REFERRAL TIMELINE
    -------------------------------------------------------------------- */

    invitedAt:
      safeDate(row.invited_at),

    openedAt:
      safeDate(row.opened_at),

    registeredAt:
      safeDate(row.registered_at),

    activatedAt:
      safeDate(row.activated_at),

    rewardedAt:
      safeDate(row.rewarded_at),

    expiredAt:
      safeDate(row.expired_at),

    cancelledAt:
      safeDate(row.cancelled_at),

    occurredAt:
      safeDate(
        row.rewarded_at ||
        row.activated_at ||
        row.registered_at ||
        row.opened_at ||
        row.invited_at ||
        row.created_at
      ),

    createdAt:
      safeDate(row.created_at),

    updatedAt:
      safeDate(row.updated_at),

    currentMemberId:
      owner.id,

    simulated
  };
}

/* ==========================================================================
   VERIFY REFERRAL NETWORK OWNERSHIP
============================================================================ */

function verifyNetwork(
  data,
  row,
  entitlements
) {
  if (
    data?.memberId !== row.id ||
    data.canRecruit !== true ||
    data.membershipType !== entitlements.membershipType ||
    !Array.isArray(data.referrals) ||
    data.recruitmentBonus?.memberId !== row.id ||
    status(data.referralCode) !==
      status(row.referral_code)
  ) {
    throw unavailable();
  }

  const parents =
    new Set(
      data.referrals
        .filter(
          referral =>
            referral.relationship === "direct"
        )
        .map(
          referral =>
            referral.recruited_signup_id
        )
    );

  const seen =
    new Set();

  for (const item of data.referrals) {
    const child =
      text(item.recruited_signup_id);

    if (
      !child ||
      child === row.id ||
      seen.has(child) ||

      ![
        "direct",
        "team"
      ].includes(item.relationship) ||

      (
        item.relationship === "direct" &&
        item.referrer_signup_id !== row.id
      ) ||

      (
        item.relationship === "team" &&
        (
          !parents.has(
            item.referrer_signup_id
          ) ||

          item.second_level_referrer_signup_id !==
            row.id
        )
      )
    ) {
      throw unavailable();
    }

    seen.add(child);
  }
}

/* ==========================================================================
   HISTORICAL REFERRAL RECORDS
============================================================================ */

async function legacyHistory(client, row) {
  const base = {
    historicalOnly:
      true,

    mergedIntoCurrentNetwork:
      false,

    financialAuthority:
      false
  };

  try {
    const records =
      new Map();

    const columns = [
      "referrer_signup_id",
      "referrer_member_id",
      "referrer_profile_id",
      "referrer_id"
    ];

    for (const column of columns) {
      const id =
        column === "referrer_profile_id"
          ? row.portal_user_id
          : row.id;

      if (!id) {
        continue;
      }

      const result =
        await client
          .from("referrals")
          .select("*")
          .eq(column, id)
          .order(
            "created_at",
            {
              ascending: false
            }
          );

      if (result.error) {
        if (
          [
            "42P01",
            "42703",
            "PGRST204",
            "PGRST205"
          ].includes(result.error.code)
        ) {
          continue;
        }

        throw unavailable();
      }

      for (const item of result.data || []) {
        if (item.id) {
          records.set(
            item.id,
            item
          );
        }
      }
    }

    return {
      ...base,

      available:
        true,

      referrals:
        [...records.values()].map(
          item => ({
            id:
              item.id,

            referredSignupId:
              getReferredMemberId(item),

            status:
              status(item.status),

            createdAt:
              safeDate(item.created_at),

            channel:
              item.channel || null,

            source:
              item.source || null,

            rewardAmount:
              null,

            financialAuthority:
              false
          })
        )
    };
  } catch {
    return {
      ...base,

      available:
        false,

      referrals:
        []
    };
  }
}

/* ==========================================================================
   REFERRAL NETWORK SUMMARY
============================================================================ */

function summaryFor(
  referrals,
  canonical,
  simulated
) {
  const direct =
    referrals.filter(
      referral => referral.direct
    );

  const team =
    referrals.filter(
      referral => referral.team
    );

  /* ------------------------------------------------------------------------
     DIRECT REFERRAL COUNTS
  ------------------------------------------------------------------------ */

  const approvedDirect =
    direct.filter(
      referral => referral.approved
    ).length;

  const pendingDirect =
    direct.filter(
      referral => referral.pending
    ).length;

  const rewardedDirect =
    direct.filter(
      referral =>
        referral.status === "rewarded"
    ).length;

  /* ------------------------------------------------------------------------
     SECOND-LEVEL REFERRAL COUNTS
  ------------------------------------------------------------------------ */

  const approvedTeam =
    team.filter(
      referral => referral.approved
    ).length;

  const pendingTeam =
    team.filter(
      referral => referral.pending
    ).length;

  const rewardedTeam =
    team.filter(
      referral =>
        referral.status === "rewarded"
    ).length;

  /* ------------------------------------------------------------------------
     REFERRAL EARNINGS
  ------------------------------------------------------------------------ */

  const directEarnings =
    recordedMoney(
      canonical.summary.directEarnings
    );

  const teamEarnings =
    recordedMoney(
      canonical.summary.teamEarnings
    );

  const total =
    money(
      directEarnings +
      teamEarnings
    );

  const rate = count =>
    direct.length
      ? Math.round(
          count /
          direct.length *
          100
        )
      : 0;

  /* ------------------------------------------------------------------------
     SUMMARY RESPONSE
  ------------------------------------------------------------------------ */

  const result = {
    totalReferrals:
      referrals.length,

    approvedReferrals:
      approvedDirect +
      approvedTeam,

    pendingReferrals:
      pendingDirect +
      pendingTeam,

    directReferrals:
      direct.length,

    approvedDirectReferrals:
      approvedDirect,

    pendingDirectReferrals:
      pendingDirect,

    rewardedDirectReferrals:
      rewardedDirect,

    teamReferrals:
      team.length,

    approvedTeamReferrals:
      approvedTeam,

    pendingTeamReferrals:
      pendingTeam,

    rewardedTeamReferrals:
      rewardedTeam,

    directEarnings,

    teamEarnings,

    totalRewardAmount:
      total,

    totalReferralEarnings:
      total,

    expectedRewardAmount:
      null,

    payoutEligible:
      null,

    payoutVerificationRequired:
      true,

    recordedEarningsIncludeHeldAwards:
      true,

    qualifyingPersonalRecruits:
      canonical.recruitmentBonus.qualifyingPersonalRecruits,

    totalRecruitmentBonusEarned:
      recordedMoney(
        canonical.summary.totalRecruitmentBonusEarned
      ),

    conversionRatePercent:
      rate(
        direct.filter(
          referral =>
            CONVERTED.has(referral.status)
        ).length
      ),

    approvalRatePercent:
      rate(approvedDirect),

    rewardRatePercent:
      rate(rewardedDirect),

    latestAt:
      sortLatest(referrals)[0]?.occurredAt ||
      null,

    ledgerSource:
      simulated
        ? "simulation"
        : "clr",

    simulated
  };

  return {
    ...result,

    shared: {
      ...result,

      estimatesOnly:
        false,

      approvalIsDisplayOnly:
        true,

      rewardBasis:
        simulated
          ? "simulated_monthly_payment"
          : "per_verified_monthly_payment"
    }
  };
}

/* ==========================================================================
   NETWORK TOWER
============================================================================ */

function towerFor(
  rows,
  summary,
  simulated
) {
  const level = (
    relationship,
    reward,
    earnings
  ) => {
    const members =
      rows.filter(
        row =>
          row.relationship === relationship
      );

    const approved =
      members.filter(
        row => row.approved
      ).length;

    const pending =
      members.filter(
        row => row.pending
      ).length;

    return {
      count:
        members.length,

      total:
        members.length,

      approvedCount:
        approved,

      approved,

      pendingCount:
        pending,

      pending,

      rewardPerApprovedMember:
        reward,

      projectedReward:
        null,

      recordedEarnings:
        earnings,

      members,

      simulated
    };
  };

  const result = {
    direct:
      level(
        "direct",

        DIRECT_REFERRAL_REWARD,

        summary.directEarnings
      ),

    team:
      level(
        "team",

        TEAM_REFERRAL_REWARD,

        summary.teamEarnings
      ),

    totalMembers:
      summary.totalReferrals,

    totalApproved:
      summary.approvedReferrals,

    totalPending:
      summary.pendingReferrals,

    projectedReferralRewards:
      null,

    payoutVerificationRequired:
      true,

    simulated
  };

  return {
    ...result,

    shared: {
      ...result,

      estimatesOnly:
        false,

      approvalIsDisplayOnly:
        true,

      totalProjectedReward:
        null,

      rewardBasis:
        simulated
          ? "simulated_monthly_payment"
          : "per_verified_monthly_payment"
    }
  };
}

/* ==========================================================================
   REFERRAL SHARE CONTROLS
============================================================================ */

function shareFor(
  member,
  url,
  simulated
) {
  const message =
    url
      ? buildReferralShareMessage(
          member,

          {
            referralUrl:
              url,

            inviterName:
              member.fullName
          }
        )
      : "";

  const enabled =
    Boolean(url);

  return {
    referralCode:
      member.referralCode,

    shareLink:
      url,

    referralUrl:
      url,

    message,

    /* --------------------------------------------------------------------
       COPY REFERRAL LINK
    -------------------------------------------------------------------- */

    copy: {
      enabled,

      label:
        "Copy Referral Link",

      value:
        url
    },

    copyMessage: {
      enabled:
        Boolean(message),

      label:
        "Copy Message",

      value:
        message
    },

    /* --------------------------------------------------------------------
       SHARE BY SMS
    -------------------------------------------------------------------- */

    text: {
      enabled,

      label:
        "Text Link",

      url:
        message
          ? "sms:?body=" +
            encodeURIComponent(message)
          : ""
    },

    /* --------------------------------------------------------------------
       SHARE BY EMAIL
    -------------------------------------------------------------------- */

    email: {
      enabled,

      label:
        "Email Link",

      url:
        message
          ? "mailto:?subject=" +
            encodeURIComponent("Join Card Leo Rewards") +
            "&body=" +
            encodeURIComponent(message)
          : ""
    },

    /* --------------------------------------------------------------------
       NATIVE SHARE
    -------------------------------------------------------------------- */

    nativeShare: {
      enabled,

      label:
        "Share Link",

      title:
        "Card Leo Rewards",

      text:
        message,

      url
    },

    /* --------------------------------------------------------------------
       REFERRAL INSTRUCTIONS
    -------------------------------------------------------------------- */

    instructions: {
      title:
        simulated
          ? "Testing Center Referrals"
          : "How To Refer A New Member",

      steps:
        simulated
          ? [
              "Create test members and assign their sponsor in the Testing Center.",

              "Record simulated qualifying membership payments."
            ]
          : [
              "Copy or share your personal referral link.",

              "Your recruit completes signup and membership activation.",

              "Qualifying monthly payments can generate $7 direct and $1 second-level awards.",

              "Every 10 qualified personal recruits can earn a $100 milestone bonus.",

              "Recorded awards may be held and require payout verification."
            ]
    }
  };
}

/* ==========================================================================
   REFERRAL SEARCH AND FILTERING
============================================================================ */

function filtersFor(query, rows) {
  const raw =
    Number(query?.limit);

  const limit =
    Number.isFinite(raw) &&
    raw >= 1
      ? Math.min(
          Math.floor(raw),
          MAX_LIMIT
        )
      : DEFAULT_LIMIT;

  const requested =
    status(query?.status || "all");

  const activeStatus =
    VALID_STATUSES.includes(requested)
      ? requested
      : "all";

  const activeChannel =
    status(query?.channel);

  const activeSource =
    status(query?.source);

  const search =
    text(query?.search);

  /* ------------------------------------------------------------------------
     FILTER MATCHING REFERRALS
  ------------------------------------------------------------------------ */

  const matching =
    rows.filter(
      row =>
        (
          activeStatus === "all" ||
          row.status === activeStatus
        ) &&

        (
          !activeChannel ||
          status(row.channel) === activeChannel
        ) &&

        (
          !activeSource ||
          status(row.source) === activeSource
        ) &&

        (
          !search ||
          [
            row.referredEmail,
            row.referredFirstName,
            row.referredLastName,
            row.referredName,
            row.inviteCode,
            row.referralCode,
            row.statusLabel,
            row.relationshipLabel
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(search.toLowerCase())
        )
    );

  const visible =
    matching.slice(
      0,
      limit
    );

  const choices = key =>
    [
      ...new Set(
        rows
          .map(
            row => status(row[key])
          )
          .filter(Boolean)
      )
    ].sort();

  return {
    visible,

    filters: {
      statuses:
        VALID_STATUSES,

      activeStatus,

      channels:
        choices("channel"),

      activeChannel,

      sources:
        choices("source"),

      activeSource,

      search,

      limit,

      totalMatching:
        matching.length,

      returned:
        visible.length,

      hasMore:
        matching.length >
        visible.length
    }
  };
}

/* ==========================================================================
   COMPLETE REFERRAL PAYLOAD
============================================================================ */

function payload({
  row,
  member,
  canonical,
  rows,
  legacy,
  query,
  view = null
}) {
  const simulated =
    Boolean(view);

  const url =
    member.referralUrl;

  const summary =
    summaryFor(
      rows,
      canonical,
      simulated
    );

  const share =
    shareFor(
      member,
      url,
      simulated
    );

  const {
    visible,
    filters
  } = filtersFor(
    query,
    rows
  );

  /* ------------------------------------------------------------------------
     REFERRAL TIMELINES
  ------------------------------------------------------------------------ */

  const referrals =
    visible.map(
      referral => ({
        ...referral,

        referralUrl:
          url,

        shareLink:
          url,

        timeline:
          referral.createdAt
            ? [
                {
                  id:
                    `referral_linked:${referral.id}`,

                  type:
                    "referral_linked",

                  title:
                    "Referral linked",

                  occurredAt:
                    referral.createdAt,

                  relationship:
                    referral.relationship
                }
              ]
            : []
      })
    );

  /* ------------------------------------------------------------------------
     BACKWARD-COMPATIBLE FIELD ALIASES
  ------------------------------------------------------------------------ */

  const aliases = {};

  const aliasFields = [
    "totalReferrals",
    "pendingReferrals",
    "approvedReferrals",
    "directReferrals",
    "approvedDirectReferrals",
    "pendingDirectReferrals",
    "teamReferrals",
    "approvedTeamReferrals",
    "pendingTeamReferrals",
    "directEarnings",
    "teamEarnings"
  ];

  for (const key of aliasFields) {
    const snakeCase =
      key.replace(
        /[A-Z]/g,
        character =>
          "_" +
          character.toLowerCase()
      );

    aliases[snakeCase] =
      summary[key];
  }

  /* ------------------------------------------------------------------------
     API RESPONSE
  ------------------------------------------------------------------------ */

  return {
    authenticated:
      true,

    simulated,

    simulationOnly:
      simulated,

    ledgerSource:
      summary.ledgerSource,

    entitlements:
      member.entitlements,

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    teamRelationshipsPreserved:
      true,

    referralLinkReady:
      Boolean(url),

    recruitmentBonus:
      redact(canonical.recruitmentBonus),

    legacyHistory:
      legacy,

    member,

    /* --------------------------------------------------------------------
       REFERRAL DASHBOARD SUMMARY
    -------------------------------------------------------------------- */

    summary: {
      profileId:
        row.id,

      memberId:
        row.id,

      memberName:
        member.fullName,

      email:
        member.email,

      memberStatus:
        member.status,

      paymentStatus:
        member.paymentStatus,

      membershipStatus:
        member.membershipStatus,

      approvalStatus:
        member.approvalStatus,

      tier:
        member.tier,

      tierLabel:
        member.tierLabel,

      membershipType:
        member.membershipType,

      isLifetimeFounder:
        member.isLifetimeFounder,

      referralCode:
        member.referralCode,

      referralLink:
        url,

      referralUrl:
        url,

      personalReferralUrl:
        url,

      ...summary,

      ...aliases,

      total_earned:
        summary.totalReferralEarnings,

      totals:
        summary
    },

    /* --------------------------------------------------------------------
       PERSONAL REFERRAL INFORMATION
    -------------------------------------------------------------------- */

    referral: {
      code:
        member.referralCode,

      referralCode:
        member.referralCode,

      referral_code:
        member.referralCode,

      shareLink:
        url,

      referralLink:
        url,

      referralUrl:
        url,

      personalReferralUrl:
        url,

      signupUrl:
        url,

      shareMessage:
        share.message,

      directRewardAmount:
        DIRECT_REFERRAL_REWARD,

      teamRewardAmount:
        TEAM_REFERRAL_REWARD,

      controls:
        share,

      emptyState: {
        referralCode:
          member.referralCode,

        shareLink:
          url,

        headline:
          "Start building your Card Leo referral team.",

        message:
          simulated
            ? "Create and link members in your testing scenario."
            : "Your direct and team activity appears here as members join.",

        steps:
          share.instructions.steps
      }
    },

    /* --------------------------------------------------------------------
       SHARE CONTROLS
    -------------------------------------------------------------------- */

    share,

    /* --------------------------------------------------------------------
       FULL NETWORK TOWER
    -------------------------------------------------------------------- */

    tower:
      towerFor(
        rows,
        summary,
        simulated
      ),

    /* --------------------------------------------------------------------
       VISIBLE REFERRAL GROUPS
    -------------------------------------------------------------------- */

    groups: {
      direct:
        referrals.filter(
          referral => referral.direct
        ),

      team:
        referrals.filter(
          referral => referral.team
        ),

      approved:
        referrals.filter(
          referral => referral.approved
        ),

      pending:
        referrals.filter(
          referral => referral.pending
        )
    },

    /* --------------------------------------------------------------------
       FULL NETWORK COUNTS
    -------------------------------------------------------------------- */

    network: {
      direct: {
        total:
          summary.directReferrals,

        approved:
          summary.approvedDirectReferrals,

        pending:
          summary.pendingDirectReferrals
      },

      team: {
        total:
          summary.teamReferrals,

        approved:
          summary.approvedTeamReferrals,

        pending:
          summary.pendingTeamReferrals
      },

      total:
        summary.totalReferrals,

      approved:
        summary.approvedReferrals,

      pending:
        summary.pendingReferrals
    },

    filters,

    referrals,

    /* --------------------------------------------------------------------
       TESTING SCENARIO
    -------------------------------------------------------------------- */

    ...(
      view
        ? {
            scenarioId:
              view.scenarioId,

            simulation:
              view,

            providerVerified:
              false,

            productionVerified:
              false
          }
        : {}
    )
  };
}

/* ==========================================================================
   TESTING CENTER REFERRAL NETWORK
============================================================================ */

function testingPayload(
  {
    row,
    context,
    view
  },
  query
) {
  /* ------------------------------------------------------------------------
     MAP SIMULATED REFERRALS
  ------------------------------------------------------------------------ */

  const map = (
    member,
    relationship
  ) =>
    mapReferral(
      {
        id:
          member.id,

        recruited_signup_id:
          member.id,

        referrer_signup_id:
          member.referrerId?.replace(
            /^sim_/,
            ""
          ) || null,

        second_level_referrer_signup_id:
          relationship === "team"
            ? row.id
            : null,

        relationship,

        first_name:
          member.firstName,

        last_name:
          member.lastName,

        simulatedActive:
          member.benefitsActive === true,

        status:
          member.benefitsActive
            ? "active"
            : member.missedPeriods.length
              ? "suspended"
              : "pending",

        source:
          "testing-center"
      },

      row,

      true
    );

  /* ------------------------------------------------------------------------
     LOAD ALL DIRECT AND SECOND-LEVEL MEMBERS
  ------------------------------------------------------------------------ */

  const rows =
    sortLatest([
      ...view.directReferrals.map(
        member =>
          map(
            member,
            "direct"
          )
      ),

      ...view.teamReferrals.map(
        member =>
          map(
            member,
            "team"
          )
      )
    ]);

  /* ------------------------------------------------------------------------
     RECRUITMENT BONUS STATUS
  ------------------------------------------------------------------------ */

  const totalsCentsByStatus = {
    held: 0,
    available: 0,
    paid: 0
  };

  const bonusAwards =
    view.awards.filter(
      award =>
        award.kind === "bonus"
    );

  for (const award of bonusAwards) {
    const bucket =
      award.status === "paid"
        ? "paid"
        : award.eligibility?.eligible
          ? "available"
          : "held";

    totalsCentsByStatus[bucket] +=
      award.amountCents;
  }

  /* ------------------------------------------------------------------------
     VERIFIED SIMULATED FINANCIAL TOTALS
  ------------------------------------------------------------------------ */

  const canonical = {
    summary: {
      directEarnings:
        view.earnings.directCents / 100,

      teamEarnings:
        view.earnings.secondLevelCents / 100,

      totalRecruitmentBonusEarned:
        view.earnings.bonusCents / 100
    },

    recruitmentBonus: {
      memberId:
        row.id,

      simulated:
        true,

      qualifyingPersonalRecruits:
        view.member.qualifyingPersonalRecruits,

      personalRecruitsPerMilestone:
        PROGRAM_RULES.referral.personalRecruitsPerMilestone,

      bonusCentsPerMilestone:
        PROGRAM_RULES.referral.bonusCentsPerMilestone,

      totalsCentsByStatus,

      payoutRequirements: {
        requiresSeparatePayoutVerification:
          true
      }
    }
  };

  /* ------------------------------------------------------------------------
     TESTING MEMBER RESPONSE
  ------------------------------------------------------------------------ */

  return payload({
    row,

    member:
      memberPayload(
        row,
        context.entitlements,
        "",
        view
      ),

    canonical,

    rows,

    query,

    view,

    legacy: {
      historicalOnly:
        true,

      mergedIntoCurrentNetwork:
        false,

      financialAuthority:
        false,

      available:
        false,

      referrals:
        []
    }
  });
}

/* ==========================================================================
   MAIN PORTAL REFERRALS HANDLER
============================================================================ */

export function createPortalReferralsHandler({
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
          "portal_referrals"
      });

      /* ==================================================================
         TESTING CENTER ACCOUNT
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
            req.query
          ),

          "Testing referrals loaded successfully."
        );
      }

      /* ==================================================================
         AUTHENTICATE REGULAR OR FOUNDER MEMBER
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
         VALIDATE MEMBER AUTHORIZATION
      ------------------------------------------------------------------ */

      const requiredBooleanFields = [
        "canRecruit",
        "canAccessPortal",
        "membershipActive",
        "isLifetimeFounder",
        "requiresMonthlyPayment"
      ];

      if (
        !context?.member?.id ||
        !object(entitlements) ||

        ![
          "regular",
          "founder"
        ].includes(
          entitlements.membershipType
        ) ||

        requiredBooleanFields.some(
          key =>
            typeof entitlements[key] !== "boolean"
        )
      ) {
        throw unavailable();
      }

      /* ------------------------------------------------------------------
         MEMBERSHIP STATUS RESTRICTIONS
      ------------------------------------------------------------------ */

      if (
        !entitlements.canRecruit ||
        !entitlements.canAccessPortal ||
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

          founder
            ? "Your founder membership requires review."
            : "Your membership is not currently active.",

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

      const {
        data: row,
        error
      } =
        await client
          .from("signups")
          .select("*")
          .eq(
            "id",
            context.member.id
          )
          .limit(1)
          .maybeSingle();

      if (
        error ||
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
         MEMBERSHIP SNAPSHOT VALIDATION
      ------------------------------------------------------------------ */

      const membershipFields = [
        "status",
        "payment_status",
        "membership_status",
        "account_status",
        "approval_status"
      ];

      for (const key of membershipFields) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          throw unavailable();
        }
      }

      /* ------------------------------------------------------------------
         LIFETIME FOUNDER STATUS
      ------------------------------------------------------------------ */

      const memberRow =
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

      const member =
        memberPayload(
          memberRow,
          entitlements,
          referralUrl(memberRow, env)
        );

      /* ==================================================================
         LOAD VERIFIED REFERRAL NETWORK
      ================================================================== */

      const [
        canonical,
        legacy
      ] = await Promise.all([
        getOverview({
          memberId:
            row.id
        }),

        legacyHistory(
          client,
          row
        )
      ]);

      /* ------------------------------------------------------------------
         VERIFY REFERRAL OWNERSHIP
      ------------------------------------------------------------------ */

      verifyNetwork(
        canonical,
        row,
        entitlements
      );

      /* ------------------------------------------------------------------
         MAP DIRECT AND TEAM REFERRALS
      ------------------------------------------------------------------ */

      const rows =
        sortLatest(
          canonical.referrals.map(
            item =>
              mapReferral(
                item,
                row
              )
          )
        );

      /* ==================================================================
         BUILD COMPLETE REFERRAL RESPONSE
      ================================================================== */

      const result =
        payload({
          row,

          member,

          canonical,

          rows,

          legacy,

          query:
            req.query
        });

      /* ------------------------------------------------------------------
         SUCCESS LOG
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope:
          "portal_referrals",

        memberId:
          row.id,

        totalReferrals:
          result.summary.totalReferrals
      });

      return ok(
        res,

        result,

        "Referrals loaded successfully."
      );
    } catch (error) {
      /* ==================================================================
         ERROR HANDLING
      ================================================================== */

      const http =
        Number(error?.status);

      if (http === 401) {
        clearAuthCookies(res);

        return unauthorized(
          res,

          "Please sign in to view your referrals."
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
            "REFERRAL_SERVICE_UNAVAILABLE",

          message:
            http === 403
              ? "Your membership does not allow this request."
              : "Unable to verify your referrals right now. Please try again."
        });
      }

      logRequestError(
        req,

        {
          code:
            "PORTAL_REFERRALS_FAILED"
        },

        {
          scope:
            "portal_referrals_unexpected"
        }
      );

      return serverError(
        res,

        "Failed to load portal referrals."
      );
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createPortalReferralsHandler();