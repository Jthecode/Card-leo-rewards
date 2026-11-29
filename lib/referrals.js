/**
 * Card Leo Rewards — File 81.
 *
 * Existing display/share helpers plus server-only referral linking/reporting.
 *
 * Display estimates never authorize commissions or payouts.
 *
 * Server methods require authenticated/trusted signup IDs.
 * Never expose the Supabase service role or accept caller-selected
 * financial amounts.
 */

import {
  PROGRAM_RULES,
  calculateRecruitmentBonusProgress,
} from "./program-rules.js";

const DEFAULT_PUBLIC_ORIGIN =
  "https://www.cardleorewards.com";

const DIRECT_REFERRAL_REWARD =
  PROGRAM_RULES.monthlyAllocation.directReferralCents / 100;

const TEAM_REFERRAL_REWARD =
  PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents / 100;

const ACTIVE_MEMBER_STATUSES = new Set([
  "active",
  "approved",
  "paid",
  "current",
  "complete",
  "completed",
  "succeeded",
]);

const ACTIVE_PAYMENT_STATUSES = new Set([
  "paid",
  "active",
  "current",
  "complete",
  "completed",
  "succeeded",
]);

const ACTIVE_APPROVAL_STATUSES = new Set([
  "approved",
  "active",
  "complete",
  "completed",
]);

const APPROVED_REFERRAL_STATUSES = new Set([
  "activated",
  "approved",
  "active",
  "reward_pending",
  "rewarded",
]);

const PENDING_REFERRAL_STATUSES = new Set([
  "invited",
  "opened",
  "registered",
  "pending",
  "payment_pending",
  "pending_payment",
]);

const TERMINAL_REFERRAL_STATUSES = new Set([
  "expired",
  "cancelled",
  "denied",
  "failed",
]);

/* ==========================================================================
   BASIC HELPERS
============================================================================ */

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeEmail(value) {
  return normalizeText(value).toLowerCase();
}

function normalizeStatus(value) {
  return normalizeText(value).toLowerCase();
}

function onlyAlphaNumeric(value) {
  return normalizeText(value).replace(
    /[^a-zA-Z0-9]/g,
    ""
  );
}

function titleCase(value) {
  return normalizeText(value)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(
      part =>
        part.charAt(0).toUpperCase() +
        part.slice(1).toLowerCase()
    )
    .join(" ");
}

function money(value) {
  const number = Number(value || 0);

  if (!Number.isFinite(number)) {
    return 0;
  }

  return Number(number.toFixed(2));
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
    normalizeEmail(value)
  );
}

/* ==========================================================================
   REFERRAL CODE
============================================================================ */

function cleanReferralCode(value, depth = 0) {
  const raw = normalizeText(value);

  if (
    !raw ||
    raw.length > 2048 ||
    depth > 5
  ) {
    return "";
  }

  try {
    const parsed = new URL(raw);

    const fromUrl = [
      "ref",
      "referral",
      "referral_code",
      "sponsor",
      "code",
    ]
      .map(
        key => parsed.searchParams.get(key)
      )
      .find(Boolean);

    return fromUrl
      ? cleanReferralCode(
          fromUrl,
          depth + 1
        )
      : "";
  } catch {
    // Plain code or query fragment.
  }

  return raw
    .replace(
      /^(?:ref|referral|referral_code|sponsor|code)=/i,
      ""
    )
    .toLowerCase()
    .replace(
      /[^a-z0-9._@-]/g,
      ""
    );
}

function buildReferralCode(member = {}) {
  const existing = cleanReferralCode(
    member.referral_code ||
    member.referralCode ||
    member.sponsor_code ||
    member.sponsorCode
  );

  if (existing) {
    return existing;
  }

  const memberId = onlyAlphaNumeric(
    member.id ||
    member.member_id ||
    member.memberId ||
    member.signup_id ||
    member.signupId
  );

  if (memberId) {
    return `CL-${memberId
      .slice(0, 8)
      .toUpperCase()}`;
  }

  const email = normalizeEmail(
    member.email
  );

  if (email) {
    const prefix = onlyAlphaNumeric(
      email.split("@")[0]
    );

    if (prefix) {
      return `CL-${prefix
        .slice(0, 8)
        .toUpperCase()}`;
    }
  }

  const name = onlyAlphaNumeric(
    member.full_name ||
    member.fullName ||
    member.name
  );

  if (name) {
    return `CL-${name
      .slice(0, 8)
      .toUpperCase()}`;
  }

  return "";
}

/* ==========================================================================
   REFERRAL URL
============================================================================ */

function buildReferralUrl(
  memberOrCode,
  options = {}
) {
  const code =
    typeof memberOrCode === "string"
      ? cleanReferralCode(memberOrCode)
      : buildReferralCode(memberOrCode || {});

  if (!code) {
    return "";
  }

  try {
    const base = new URL(
      normalizeText(
        options.origin ||
        options.baseUrl ||
        options.base_url ||
        DEFAULT_PUBLIC_ORIGIN
      )
    );

    if (
      !["https:", "http:"].includes(
        base.protocol
      ) ||
      base.username ||
      base.password
    ) {
      return "";
    }

    const path = normalizeText(
      options.signupPath ||
      options.signup_path ||
      "/signup.html"
    );

    const url = new URL(
      path,
      base.origin
    );

    if (url.origin !== base.origin) {
      return "";
    }

    url.searchParams.set("ref", code);

    return url.toString();
  } catch {
    return "";
  }
}

/* ==========================================================================
   SHARE MESSAGE
============================================================================ */

function buildReferralShareMessage(
  memberOrCode,
  options = {}
) {
  const referralUrl =
    options.referralUrl ||
    options.referral_url ||
    buildReferralUrl(
      memberOrCode,
      options
    );

  if (!referralUrl) {
    return "";
  }

  const inviterName = normalizeText(
    options.inviterName ||
    options.inviter_name ||
    memberOrCode?.first_name ||
    memberOrCode?.firstName ||
    memberOrCode?.full_name ||
    memberOrCode?.fullName ||
    memberOrCode?.name
  );

  const intro = inviterName
    ? `${inviterName} invited you to join Card Leo Rewards.`
    : "You were invited to join Card Leo Rewards.";

  return [
    intro,
    "Use this personal referral link to create your account:",
    referralUrl,
    "Complete signup and membership activation so your account can be connected to the referral team.",
  ].join("\n\n");
}

/* ==========================================================================
   MEMBER STATUS — DISPLAY HELPERS
============================================================================ */

function isMemberApproved(member = {}) {
  // A verified File 5 context supports lifetime founders
  // without monthly bills.
  //
  // These synchronous helpers are for display,
  // never payout authorization.
  if (
    member.entitlements &&
    typeof member.entitlements.membershipActive ===
      "boolean"
  ) {
    return member.entitlements.membershipActive;
  }

  const blocked = new Set([
    "blocked",
    "banned",
    "disabled",
    "suspended",
    "paused",
    "denied",
    "rejected",
    "closed",
    "deleted",
    "fraud",
    "canceled",
    "cancelled",
    "inactive",
    "expired",
  ]);

  if (
    blocked.has(
      normalizeStatus(member.status)
    )
  ) {
    return false;
  }

  const membership = normalizeStatus(
    member.membership_status ||
    member.membershipStatus
  );

  const payment = normalizeStatus(
    member.payment_status ||
    member.paymentStatus
  );

  const approval = normalizeStatus(
    member.approval_status ||
    member.approvalStatus
  );

  return (
    ACTIVE_PAYMENT_STATUSES.has(payment) &&
    !blocked.has(membership) &&
    (
      ACTIVE_MEMBER_STATUSES.has(
        normalizeStatus(member.status)
      ) ||
      ACTIVE_MEMBER_STATUSES.has(
        membership
      ) ||
      ACTIVE_APPROVAL_STATUSES.has(
        approval
      )
    )
  );
}

function isMemberPaid(member = {}) {
  if (
    member.entitlements?.isLifetimeFounder === true
  ) {
    return (
      member.entitlements.membershipActive === true
    );
  }

  return ACTIVE_PAYMENT_STATUSES.has(
    normalizeStatus(
      member.payment_status ||
      member.paymentStatus
    )
  );
}

/* ==========================================================================
   REFERRAL STATUS
============================================================================ */

function isReferralApproved(referral = {}) {
  return APPROVED_REFERRAL_STATUSES.has(
    normalizeStatus(
      referral.status ||
      referral.referral_status
    )
  );
}

function isReferralPending(referral = {}) {
  const status = normalizeStatus(
    referral.status ||
    referral.referral_status
  );

  if (
    TERMINAL_REFERRAL_STATUSES.has(status) ||
    APPROVED_REFERRAL_STATUSES.has(status)
  ) {
    return false;
  }

  return (
    PENDING_REFERRAL_STATUSES.has(status) ||
    !status
  );
}

/* ==========================================================================
   RELATIONSHIP IDS

   Profile-ID aliases remain for historical display compatibility.
   Server linking below accepts signup IDs only.
============================================================================ */

function getReferrerMemberId(referral = {}) {
  return normalizeText(
    referral.referrer_signup_id ||
    referral.referrer_member_id ||
    referral.referrer_profile_id ||
    referral.referrer_id ||
    referral.referrerId
  );
}

function getReferredMemberId(referral = {}) {
  return normalizeText(
    referral.recruited_signup_id ||
    referral.referred_signup_id ||
    referral.referred_member_id ||
    referral.referred_profile_id ||
    referral.referred_id ||
    referral.referredId
  );
}

/* ==========================================================================
   DIRECT / SECOND-LEVEL RELATIONSHIP
============================================================================ */

function determineReferralRelationship(
  referral = {},
  currentMember = {}
) {
  const currentId = normalizeText(
    currentMember.id ||
    currentMember.member_id ||
    currentMember.memberId ||
    currentMember.signup_id ||
    currentMember.signupId
  ).toLowerCase();

  const referrerId =
    getReferrerMemberId(
      referral
    ).toLowerCase();

  const referredId =
    getReferredMemberId(
      referral
    ).toLowerCase();

  if (
    currentId &&
    referredId === currentId
  ) {
    return "referred_me";
  }

  if (
    currentId &&
    referrerId === currentId
  ) {
    return "direct";
  }

  // Saved IDs take precedence over an unrelated
  // or misleading referral code.
  if (!referrerId) {
    const ownCode = cleanReferralCode(
      buildReferralCode(currentMember)
    );

    const referralCode = cleanReferralCode(
      referral.referral_code ||
      referral.referralCode ||
      referral.sponsor_code ||
      referral.sponsorCode
    );

    if (
      ownCode &&
      referralCode === ownCode
    ) {
      return "direct";
    }
  }

  const uplineId = normalizeText(
    referral.second_level_referrer_signup_id ||
    referral.upline_signup_id ||
    referral.grandparent_signup_id
  ).toLowerCase();

  if (
    currentId &&
    uplineId === currentId
  ) {
    return "team";
  }

  return "unrelated";
}

/* ==========================================================================
   DISPLAY ESTIMATE — NOT AN AWARD OR PAYOUT
============================================================================ */

function getReferralRewardAmount(
  referral = {},
  currentMember = {}
) {
  if (!isReferralApproved(referral)) {
    return 0;
  }

  const relationship =
    determineReferralRelationship(
      referral,
      currentMember
    );

  if (relationship === "direct") {
    return DIRECT_REFERRAL_REWARD;
  }

  if (relationship === "team") {
    return TEAM_REFERRAL_REWARD;
  }

  return 0;
}

/* ==========================================================================
   SELF-REFERRAL PROTECTION
============================================================================ */

function isSelfReferral({
  referrer,
  referred,
} = {}) {
  if (!referrer || !referred) {
    return false;
  }

  const referrerId = normalizeText(
    referrer.id ||
    referrer.member_id ||
    referrer.memberId
  );

  const referredId = normalizeText(
    referred.id ||
    referred.member_id ||
    referred.memberId
  );

  if (
    referrerId &&
    referredId &&
    referrerId === referredId
  ) {
    return true;
  }

  const referrerEmail = normalizeEmail(
    referrer.email
  );

  const referredEmail = normalizeEmail(
    referred.email
  );

  return Boolean(
    referrerEmail &&
    referredEmail &&
    referrerEmail === referredEmail
  );
}

/* ==========================================================================
   LEGACY SPONSOR MATCHING — DISPLAY / SEARCH ONLY

   Financial linking uses saved referral codes and signup IDs
   through the server service below.
============================================================================ */

function getPossibleSponsorValues(input = {}) {
  return [
    input.referral_code,
    input.referralCode,
    input.sponsor_code,
    input.sponsorCode,
    input.referral_email,
    input.referralEmail,
    input.sponsor_email,
    input.sponsorEmail,
    input.referral_name,
    input.referralName,
    input.sponsor_name,
    input.sponsorName,
  ]
    .map(normalizeText)
    .filter(Boolean);
}

function doesMemberMatchSponsor(
  member = {},
  sponsorInput = {}
) {
  const sponsorValues =
    getPossibleSponsorValues(
      sponsorInput
    );

  if (!sponsorValues.length) {
    return false;
  }

  const memberReferralCode =
    cleanReferralCode(
      buildReferralCode(member)
    );

  const memberEmail = normalizeEmail(
    member.email
  );

  const memberFullName = normalizeText(
    member.full_name ||
    member.fullName ||
    member.name ||
    [
      member.first_name ||
        member.firstName,
      member.last_name ||
        member.lastName,
    ]
      .filter(Boolean)
      .join(" ")
  ).toLowerCase();

  return sponsorValues.some(value => {
    const cleanedCode =
      cleanReferralCode(value);

    const cleanedEmail =
      normalizeEmail(value);

    const cleanedName =
      normalizeText(value).toLowerCase();

    if (
      memberReferralCode &&
      cleanedCode &&
      memberReferralCode === cleanedCode
    ) {
      return true;
    }

    if (
      memberEmail &&
      isValidEmail(cleanedEmail) &&
      memberEmail === cleanedEmail
    ) {
      return true;
    }

    return Boolean(
      memberFullName &&
      cleanedName &&
      memberFullName === cleanedName
    );
  });
}

/* ==========================================================================
   REWARD IDEMPOTENCY
============================================================================ */

function buildReferralRewardKey({
  referralId,
  memberId,
  relationship,
  allocationId,
  invoiceId,
  billingPeriodStart,
} = {}) {
  const recipient =
    normalizeText(memberId);

  const kind =
    normalizeStatus(relationship);

  if (
    !recipient ||
    !["direct", "team", "second_level"].includes(kind)
  ) {
    return "";
  }

  if (normalizeText(allocationId)) {
    return [
      "referral",
      "allocation",
      normalizeText(allocationId),
      recipient,
      kind,
    ].join(":");
  }

  if (
    normalizeText(invoiceId) &&
    /^\d{4}-\d{2}-\d{2}$/.test(
      normalizeText(billingPeriodStart)
    )
  ) {
    return [
      "referral",
      "invoice",
      normalizeText(invoiceId),
      normalizeText(billingPeriodStart),
      recipient,
      kind,
    ].join(":");
  }

  // Historical one-time key compatibility only.
  // New financial writes use File 3's unique
  // allocation/award constraints.
  return normalizeText(referralId)
    ? [
        "referral",
        normalizeText(referralId),
        recipient,
        kind,
      ].join(":")
    : "";
}

/* ==========================================================================
   REFERRAL DISPLAY SUMMARY
============================================================================ */

function summarizeReferralActivity(
  referrals = [],
  currentMember = {}
) {
  const summary = {
    totalReferrals: 0,

    estimatesOnly: true,
    rewardBasis: "per_verified_monthly_payment",

    directReferrals: 0,
    approvedDirectReferrals: 0,
    pendingDirectReferrals: 0,

    teamReferrals: 0,
    approvedTeamReferrals: 0,
    pendingTeamReferrals: 0,

    referredMe: 0,

    approvedReferrals: 0,
    pendingReferrals: 0,

    directEarnings: 0,
    teamEarnings: 0,
    totalReferralEarnings: 0,
  };

  for (const referral of referrals) {
    const relationship =
      determineReferralRelationship(
        referral,
        currentMember
      );

    if (relationship === "unrelated") {
      continue;
    }

    const approved =
      isReferralApproved(referral);

    const pending =
      isReferralPending(referral);

    const rewardAmount =
      getReferralRewardAmount(
        referral,
        currentMember
      );

    if (relationship === "referred_me") {
      summary.referredMe += 1;
      continue;
    }

    summary.totalReferrals += 1;

    if (relationship === "direct") {
      summary.directReferrals += 1;

      if (approved) {
        summary.approvedDirectReferrals += 1;
      }

      if (pending) {
        summary.pendingDirectReferrals += 1;
      }

      summary.directEarnings += rewardAmount;
    }

    if (relationship === "team") {
      summary.teamReferrals += 1;

      if (approved) {
        summary.approvedTeamReferrals += 1;
      }

      if (pending) {
        summary.pendingTeamReferrals += 1;
      }

      summary.teamEarnings += rewardAmount;
    }

    if (approved) {
      summary.approvedReferrals += 1;
    }

    if (pending) {
      summary.pendingReferrals += 1;
    }
  }

  summary.directEarnings =
    money(summary.directEarnings);

  summary.teamEarnings =
    money(summary.teamEarnings);

  summary.totalReferralEarnings = money(
    summary.directEarnings +
    summary.teamEarnings
  );

  return summary;
}

/* ==========================================================================
   PORTAL DISPLAY MAPPING
============================================================================ */

function mapReferralForPortal(
  referral = {},
  currentMember = {}
) {
  const relationship =
    determineReferralRelationship(
      referral,
      currentMember
    );

  const approved =
    isReferralApproved(referral);

  const pending =
    isReferralPending(referral);

  const rewardAmount =
    getReferralRewardAmount(
      referral,
      currentMember
    );

  return {
    ...referral,

    relationship,

    relationshipLabel:
      relationship === "direct"
        ? "Direct Referral"
        : relationship === "team"
          ? "Team Referral"
          : relationship === "referred_me"
            ? "Referred You"
            : "Unrelated",

    approved,
    pending,
    rewardAmount,

    rewardIsEstimate: true,

    rewardBasis:
      "per_verified_monthly_payment",

    rewardLabel:
      rewardAmount > 0
        ? `$${rewardAmount.toFixed(2)}`
        : "$0.00",
  };
}

/* ==========================================================================
   TOWER DISPLAY
============================================================================ */

function buildReferralTower(
  referrals = [],
  currentMember = {}
) {
  const mapped = referrals.map(
    referral =>
      mapReferralForPortal(
        referral,
        currentMember
      )
  );

  const direct = mapped.filter(
    item => item.relationship === "direct"
  );

  const team = mapped.filter(
    item => item.relationship === "team"
  );

  const directApproved = direct.filter(
    item => item.approved
  );

  const teamApproved = team.filter(
    item => item.approved
  );

  return {
    estimatesOnly: true,

    rewardBasis:
      "per_verified_monthly_payment",

    direct: {
      members: direct,
      total: direct.length,
      approved: directApproved.length,

      pending:
        direct.filter(
          item => item.pending
        ).length,

      rewardPerApprovedMember:
        DIRECT_REFERRAL_REWARD,

      projectedReward: money(
        directApproved.length *
        DIRECT_REFERRAL_REWARD
      ),
    },

    team: {
      members: team,
      total: team.length,
      approved: teamApproved.length,

      pending:
        team.filter(
          item => item.pending
        ).length,

      rewardPerApprovedMember:
        TEAM_REFERRAL_REWARD,

      projectedReward: money(
        teamApproved.length *
        TEAM_REFERRAL_REWARD
      ),
    },

    totalMembers:
      direct.length + team.length,

    totalApproved:
      directApproved.length +
      teamApproved.length,

    totalProjectedReward: money(
      directApproved.length *
        DIRECT_REFERRAL_REWARD +
      teamApproved.length *
        TEAM_REFERRAL_REWARD
    ),
  };
}

/* ==========================================================================
   EXISTING PUBLIC EXPORTS
============================================================================ */

export {
  DIRECT_REFERRAL_REWARD,
  TEAM_REFERRAL_REWARD,

  ACTIVE_MEMBER_STATUSES,
  ACTIVE_PAYMENT_STATUSES,
  ACTIVE_APPROVAL_STATUSES,
  APPROVED_REFERRAL_STATUSES,
  PENDING_REFERRAL_STATUSES,
  TERMINAL_REFERRAL_STATUSES,

  normalizeText,
  normalizeEmail,
  normalizeStatus,
  onlyAlphaNumeric,
  titleCase,
  money,
  isValidEmail,

  cleanReferralCode,
  buildReferralCode,
  buildReferralUrl,
  buildReferralShareMessage,

  isMemberApproved,
  isMemberPaid,

  isReferralApproved,
  isReferralPending,

  getReferrerMemberId,
  getReferredMemberId,

  determineReferralRelationship,
  getReferralRewardAmount,

  isSelfReferral,

  getPossibleSponsorValues,
  doesMemberMatchSponsor,

  buildReferralRewardKey,

  summarizeReferralActivity,
  mapReferralForPortal,
  buildReferralTower,
};

/* ==========================================================================
   SERVER REFERRAL SERVICE

   Lazy imports keep the existing pure display helpers browser-compatible.
============================================================================ */

export class ReferralError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "ReferralError";
    this.status = status;
    this.code = code;
  }
}

const REFERRAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function referralFailure(
  status,
  code,
  message
) {
  return new ReferralError(
    status,
    code,
    message
  );
}

function referralUnavailable() {
  return referralFailure(
    503,
    "REFERRAL_SERVICE_UNAVAILABLE",
    "Referral information is temporarily unavailable."
  );
}

function trustedSignupId(value) {
  const clean =
    normalizeText(value).toLowerCase();

  if (!REFERRAL_UUID.test(clean)) {
    throw referralFailure(
      400,
      "INVALID_REFERRAL_MEMBER_ID",
      "A valid signup member ID is required."
    );
  }

  return clean;
}

export function getRecruitmentBonusProgress(
  options = {}
) {
  return calculateRecruitmentBonusProgress(
    options
  );
}

export function createReferralService({
  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  getEntitlements = async memberId =>
    (
      await import(
        "./member-entitlements.js"
      )
    ).getMemberEntitlements(memberId),

  getBonusSummary = async options =>
    (
      await import(
        "./referral-bonuses.js"
      )
    ).getRecruitmentBonusSummary(options),

  getAccount = async target =>
    (
      await import(
        "./rewards.js"
      )
    ).getRewardAccount(target),

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid referral timeout."
    );
  }

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(
              referralUnavailable()
            ),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function read(query) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      throw referralUnavailable();
    }

    return result.data;
  }

  async function all(build) {
    const result = [];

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
        throw referralUnavailable();
      }

      result.push(...page);

      if (result.length > 100000) {
        throw referralUnavailable();
      }

      if (page.length < 500) {
        return result;
      }
    }

    throw referralUnavailable();
  }

  function safe(fn) {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        if (error instanceof ReferralError) {
          throw error;
        }

        throw referralUnavailable();
      }
    };
  }

  async function context(memberId) {
    const result = await bounded(
      getEntitlements(memberId)
    );

    if (
      result?.member?.id !== memberId ||
      !result.entitlements
    ) {
      throw referralUnavailable();
    }

    return result;
  }

  async function sponsorByCode(
    client,
    value
  ) {
    const code = cleanReferralCode(value);

    if (!code || code.length > 100) {
      throw referralFailure(
        400,
        "REFERRAL_CODE_REQUIRED",
        "A valid saved referral code is required."
      );
    }

    const members = await read(
      client
        .from("signups")
        .select("id,referral_code")
        .ilike(
          "referral_code",
          code.replace(
            /[\\%_]/g,
            "\\$&"
          )
        )
        .limit(2)
    );

    if (!Array.isArray(members)) {
      throw referralUnavailable();
    }

    if (members.length !== 1) {
      throw referralFailure(
        409,
        "REFERRAL_CODE_NOT_UNIQUE_OR_FOUND",
        "This referral code could not be matched to exactly one member."
      );
    }

    return context(
      trustedSignupId(
        members[0].id
      )
    );
  }

  const resolveReferralSponsor = safe(
    async ({ referralCode }) => {
      const client = await bounded(
        getClient()
      );

      const sponsor =
        await sponsorByCode(
          client,
          referralCode
        );

      return {
        memberId:
          sponsor.member.id,

        firstName:
          sponsor.member.first_name ||
          "",

        lastName:
          sponsor.member.last_name ||
          "",

        referralCode:
          cleanReferralCode(
            sponsor.member.referral_code
          ),

        canRecruit:
          sponsor.entitlements
            .canRecruit === true,

        membershipType:
          sponsor.entitlements
            .membershipType,
      };
    }
  );

  const linkReferral = safe(
    async ({
      recruitedMemberId,
      sponsorMemberId,
      referralCode,
    }) => {
      const recruit =
        trustedSignupId(
          recruitedMemberId
        );

      if (
        (sponsorMemberId != null) ===
        Boolean(
          normalizeText(referralCode)
        )
      ) {
        throw referralFailure(
          400,
          "AMBIGUOUS_REFERRAL_SPONSOR",
          "Supply either a trusted sponsor member ID or a saved referral code."
        );
      }

      const client = await bounded(
        getClient()
      );

      const sponsor =
        sponsorMemberId != null
          ? await context(
              trustedSignupId(
                sponsorMemberId
              )
            )
          : await sponsorByCode(
              client,
              referralCode
            );

      if (
        sponsor.member.id === recruit
      ) {
        throw referralFailure(
          409,
          "SELF_REFERRAL_NOT_ALLOWED",
          "A member cannot recruit themselves."
        );
      }

      const previous = await read(
        client
          .from(
            "clr_referral_links"
          )
          .select("*")
          .eq(
            "recruited_signup_id",
            recruit
          )
          .maybeSingle()
      );

      if (
        previous &&
        previous.referrer_signup_id !==
          sponsor.member.id
      ) {
        throw referralFailure(
          409,
          "REFERRAL_SPONSOR_PERMANENT",
          "This member already has a permanent sponsor."
        );
      }

      // Replay remains allowed if a sponsor's later payment
      // failed. Never delete or reparent the existing team.
      if (!previous) {
        if (
          sponsor.entitlements
            .canRecruit !== true
        ) {
          throw referralFailure(
            403,
            "REFERRAL_SPONSOR_NOT_ELIGIBLE",
            "This membership cannot currently recruit new members."
          );
        }

        const member = await read(
          client
            .from("signups")
            .select("id,email")
            .eq("id", recruit)
            .maybeSingle()
        );

        if (!member) {
          throw referralFailure(
            404,
            "REFERRAL_RECRUIT_NOT_FOUND",
            "The newly created member was not found."
          );
        }

        if (
          isSelfReferral({
            referrer:
              sponsor.member,
            referred:
              member,
          })
        ) {
          throw referralFailure(
            409,
            "SELF_REFERRAL_NOT_ALLOWED",
            "A member cannot recruit themselves."
          );
        }
      }

      const result = await bounded(
        client
          .rpc(
            "clr_link_referral",
            {
              p_recruit:
                recruit,

              p_sponsor:
                sponsor.member.id,
            }
          )
          .abortSignal(
            AbortSignal.timeout(
              timeoutMs
            )
          )
      );

      if (result.error) {
        const codes = {
          CLR_SPONSOR_IS_PERMANENT:
            "REFERRAL_SPONSOR_PERMANENT",

          CLR_REFERRAL_CYCLE:
            "REFERRAL_CYCLE_NOT_ALLOWED",

          CLR_CANNOT_ATTACH_SPONSOR_AFTER_PAYMENT:
            "REFERRAL_LINK_REQUIRED_BEFORE_PAYMENT",

          CLR_INVALID_REFERRAL:
            "INVALID_REFERRAL_RELATIONSHIP",
        };

        const code =
          codes[result.error.message];

        if (code) {
          throw referralFailure(
            409,
            code,
            "The database rejected this referral relationship. Existing teams were not changed."
          );
        }

        throw referralUnavailable();
      }

      if (
        result.data?.linked !== true
      ) {
        throw referralUnavailable();
      }

      return {
        linked: true,

        duplicate:
          result.data.duplicate === true,

        recruitedMemberId:
          recruit,

        sponsorMemberId:
          sponsor.member.id,

        moneyAwarded:
          false,

        message:
          "Sponsor relationship saved. Paid invoices and qualification rules determine rewards separately.",
      };
    }
  );

  const getReferralOverview = safe(
    async ({ memberId }) => {
      const owner =
        trustedSignupId(memberId);

      const current =
        await context(owner);

      const client = await bounded(
        getClient()
      );

      const direct = await all(() =>
        client
          .from(
            "clr_referral_links"
          )
          .select("*")
          .eq(
            "referrer_signup_id",
            owner
          )
          .order(
            "recruited_signup_id"
          )
      );

      const teams = [];

      for (
        let offset = 0;
        offset < direct.length;
        offset += 100
      ) {
        const parents =
          direct
            .slice(
              offset,
              offset + 100
            )
            .map(
              row =>
                row.recruited_signup_id
            );

        teams.push(
          ...await all(() =>
            client
              .from(
                "clr_referral_links"
              )
              .select("*")
              .in(
                "referrer_signup_id",
                parents
              )
              .order(
                "recruited_signup_id"
              )
          )
        );
      }

      const seen = new Set();

      const links = [
        ...direct.map(row => ({
          ...row,
          depth: 1,
        })),

        ...teams.map(row => ({
          ...row,
          depth: 2,
        })),
      ];

      const members = new Map();

      for (
        let offset = 0;
        offset < links.length;
        offset += 100
      ) {
        const ids =
          links
            .slice(
              offset,
              offset + 100
            )
            .map(
              row =>
                row.recruited_signup_id
            );

        const rows = await read(
          client
            .from("signups")
            .select("*")
            .in("id", ids)
        );

        if (!Array.isArray(rows)) {
          throw referralUnavailable();
        }

        for (const row of rows) {
          members.set(row.id, row);
        }
      }

      const referrals = links.map(
        link => {
          const key =
            link.recruited_signup_id;

          if (
            seen.has(key) ||
            key === owner
          ) {
            throw referralUnavailable();
          }

          seen.add(key);

          const member =
            members.get(key);

          if (!member) {
            throw referralUnavailable();
          }

          return {
            id:
              key,

            recruited_signup_id:
              key,

            referrer_signup_id:
              link.referrer_signup_id,

            second_level_referrer_signup_id:
              link.depth === 2
                ? owner
                : null,

            first_name:
              normalizeText(
                member.first_name
              ),

            last_name:
              normalizeText(
                member.last_name
              ),

            email:
              normalizeEmail(
                member.email
              ),

            created_at:
              link.created_at,

            status:
              isMemberApproved(member)
                ? "active"
                : "registered",

            membership_status:
              normalizeStatus(
                member.membership_status
              ),

            payment_status:
              normalizeStatus(
                member.payment_status
              ),

            accountStatus:
              normalizeStatus(
                member.status
              ),

            approvalIsDisplayOnly:
              true,
          };
        }
      );

      const results =
        await Promise.allSettled([
          bounded(
            getBonusSummary({
              memberId: owner,
            })
          ),

          bounded(
            getAccount({
              memberId: owner,
            })
          ),
        ]);

      if (
        results.some(
          result =>
            result.status !==
            "fulfilled"
        )
      ) {
        throw referralUnavailable();
      }

      const [
        bonus,
        account,
      ] = results.map(
        result => result.value
      );

      if (
        bonus?.memberId !== owner ||
        account?.memberId !== owner ||
        account.ledgerSource !== "clr"
      ) {
        throw referralUnavailable();
      }

      // File 80 provides a separately recorded historical opening balance.
      // The current award totals remain the source of payable rewards.
      const opening = account.historicalOpeningBalance;
      const historicalOpeningBalance =
        opening?.memberId === owner &&
        opening.status === "recorded" &&
        opening.currency === "USD" &&
        opening.historicalOnly === true &&
        opening.mergedIntoCurrentLedger === false &&
        opening.payableCents === null &&
        ["pending_review", "reconciled"].includes(opening.reconciliationStatus) &&
        [opening.directCents, opening.teamCents, opening.totalCents].every(
          value => Number.isSafeInteger(value) && value >= 0
        ) &&
        opening.directCents + opening.teamCents === opening.totalCents
          ? {
              status: "recorded",
              memberId: owner,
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
            }
          : {
              status: opening?.memberId === owner &&
                opening.status === "not_recorded"
                  ? "not_recorded"
                  : "unavailable",
              memberId: owner,
              historicalOnly: true,
              payoutEligible: null,
            };

      const displaySummary =
        summarizeReferralActivity(
          referrals,
          current.member
        );

      const tower =
        buildReferralTower(
          referrals,
          current.member
        );

      const referralCode =
        cleanReferralCode(
          current.member.referral_code
        );

      return {
        memberId:
          owner,

        canRecruit:
          current.entitlements
            .canRecruit === true,

        membershipType:
          current.entitlements
            .membershipType,

        referralCode,

        referralUrl:
          referralCode
            ? buildReferralUrl(
                referralCode
              )
            : "",

        referralLinkReady:
          Boolean(referralCode),

        referrals:
          referrals.map(
            referral =>
              mapReferralForPortal(
                referral,
                current.member
              )
          ),

        tower,

        summary: {
          ...displaySummary,

          historicalOpeningBalance,

          historicalDirectEarnings:
            historicalOpeningBalance.directEarnings ?? null,

          historicalTeamEarnings:
            historicalOpeningBalance.teamEarnings ?? null,

          historicalTotalReferralEarnings:
            historicalOpeningBalance.totalEarnings ?? null,

          estimatesOnly:
            false,

          projectedDirectEarnings:
            displaySummary.directEarnings,

          projectedTeamEarnings:
            displaySummary.teamEarnings,

          directEarnings:
            account.totalDirectReferralEarned,

          teamEarnings:
            account.totalOverrideEarned,

          totalReferralEarnings:
            money(
              account.totalDirectReferralEarned +
              account.totalOverrideEarned
            ),

          totalRecruitmentBonusEarned:
            account.totalRecruitmentBonusEarned,

          qualifyingPersonalRecruits:
            bonus.qualifyingPersonalRecruits,

          rewardTotalsCentsByStatus:
            account.rewardTotalsCentsByStatus,

          recordedEarningsIncludeHeldAwards:
            true,

          payoutVerificationRequired:
            true,
        },

        recruitmentBonus:
          bonus,

        teamRelationshipsPreserved:
          true,
      };
    }
  );

  return Object.freeze({
    resolveReferralSponsor,
    linkReferral,
    getReferralOverview,
  });
}

const referralService =
  createReferralService();

export const resolveReferralSponsor =
  referralService.resolveReferralSponsor;

export const linkReferral =
  referralService.linkReferral;

export const getReferralOverview =
  referralService.getReferralOverview;

export default referralService;