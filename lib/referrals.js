/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 4 — lib/referrals.js
 * ============================================================================
 *
 * Referral linking, reporting, sharing and referral network management.
 *
 * REGULAR MEMBERSHIP
 * $45 initial membership
 * $25 activation
 * $20 first membership month
 *
 * REFERRAL REWARDS
 * $7 one-time direct referral
 * $1 one-time second-level referral
 *
 * MONTHLY RENEWALS
 * $0 direct referral
 * $0 second-level referral
 *
 * FOUNDER MEMBERSHIP
 * Founder purchases do not generate referral commissions.
 * Founders may recruit qualifying regular members.
 *
 * TEAM BUILDING
 * $100 per 10 qualifying personal recruits.
 *
 * Financial awards are issued through the verified payment ledger.
 * Referral registration alone does not authorize earnings.
 *
 * API routes must authenticate and authorize all callers.
 * ============================================================================
 */

import {
  PROGRAM_RULES,
  calculateRecruitmentBonusProgress,
} from "./program-rules.js";


/* ============================================================================
   PROGRAM CONFIGURATION
============================================================================ */

const FIRST = PROGRAM_RULES.firstMonthAllocation;

const DEFAULT_PUBLIC_ORIGIN =
  "https://www.cardleorewards.com";

const DIRECT_REFERRAL_REWARD =
  FIRST.directReferralCents / 100;

const TEAM_REFERRAL_REWARD =
  FIRST.secondLevelReferralCents / 100;


/* ============================================================================
   MEMBERSHIP STATUSES
============================================================================ */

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


/* ============================================================================
   REFERRAL STATUSES
============================================================================ */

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


/* ============================================================================
   TEXT NORMALIZATION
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


/* ============================================================================
   MONEY FORMATTING
============================================================================ */

function money(value) {

  const number = Number(value || 0);

  if (!Number.isFinite(number)) {
    return 0;
  }

  return Number(number.toFixed(2));

}


/* ============================================================================
   EMAIL VALIDATION
============================================================================ */

function isValidEmail(value) {

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
    normalizeEmail(value)
  );

}


/* ============================================================================
   REFERRAL CODE CLEANING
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

    // Continue with a plain referral code.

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


/* ============================================================================
   BUILD REFERRAL CODE
============================================================================ */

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


/* ============================================================================
   BUILD PERSONAL REFERRAL URL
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


/* ============================================================================
   PERSONAL REFERRAL SHARE MESSAGE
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


/* ============================================================================
   MEMBER APPROVAL VALIDATION

   Membership approval is used for display purposes.
   Financial earnings are determined by recorded awards.
============================================================================ */

function isMemberApproved(member = {}) {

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


/* ============================================================================
   MEMBER PAYMENT STATUS
============================================================================ */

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


/* ============================================================================
   REFERRAL APPROVAL STATUS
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


/* ============================================================================
   REFERRAL MEMBER IDENTIFIERS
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


/* ============================================================================
   DETERMINE REFERRAL RELATIONSHIP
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


  const referrerId = getReferrerMemberId(
    referral
  ).toLowerCase();


  const referredId = getReferredMemberId(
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


/* ============================================================================
   ONE-TIME REFERRAL REWARD AMOUNT

   Direct referral = $7 once.
   Team referral = $1 once.

   A recorded financial award is required.

   Membership registration, active account status or
   renewal payments alone do not establish earnings.
============================================================================ */

function getReferralRewardAmount(
  referral = {},
  currentMember = {}
) {

  const relationship =
    determineReferralRelationship(
      referral,
      currentMember
    );


  const rate =

    relationship === "direct"

      ? DIRECT_REFERRAL_REWARD

      : relationship === "team"

        ? TEAM_REFERRAL_REWARD

        : 0;


  return referral.recordedRewardCents === rate * 100

    ? rate

    : 0;

}


/* ============================================================================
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


/* ============================================================================
   POSSIBLE SPONSOR VALUES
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


/* ============================================================================
   SPONSOR MATCHING
============================================================================ */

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


  const memberEmail =
    normalizeEmail(member.email);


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


/* ============================================================================
   REFERRAL REWARD REFERENCE KEY

   Compatibility helper for existing integrations.

   Database constraints enforce actual award uniqueness.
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

    ![
      "direct",
      "team",
      "second_level",
    ].includes(kind)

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


  return normalizeText(referralId)

    ? [

        "referral",

        normalizeText(referralId),

        recipient,

        kind,

      ].join(":")

    : "";

}


/* ============================================================================
   REFERRAL ACTIVITY SUMMARY
============================================================================ */

function summarizeReferralActivity(
  referrals = [],
  currentMember = {}
) {

  const summary = {

    totalReferrals: 0,

    estimatesOnly: true,

    rewardBasis:
      "one_time_initial_membership",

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


  summary.totalReferralEarnings =
    money(

      summary.directEarnings +

      summary.teamEarnings

    );


  return summary;

}


/* ============================================================================
   PORTAL REFERRAL DISPLAY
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


    rewardIsEstimate:

      referral.recordedRewardCents == null,


    rewardBasis:

      "one_time_initial_membership",


    rewardLabel:

      rewardAmount > 0

        ? `$${rewardAmount.toFixed(2)}`

        : "$0.00",

  };

}


/* ============================================================================
   PERSONAL REFERRAL TOWER

   The tower only includes direct referrals and
   second-level team referrals.

   Earnings are calculated from recorded awards.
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


  function group(kind, rate) {

    const members = mapped.filter(

      referral =>
        referral.relationship === kind

    );


    return {

      members,

      total: members.length,


      approved:

        members.filter(

          referral => referral.approved

        ).length,


      pending:

        members.filter(

          referral => referral.pending

        ).length,


      rewardPerApprovedMember: rate,


      projectedReward:

        money(

          members.reduce(

            (sum, referral) =>

              sum + referral.rewardAmount,

            0

          )

        ),

    };

  }


  const direct = group(
    "direct",
    DIRECT_REFERRAL_REWARD
  );


  const team = group(
    "team",
    TEAM_REFERRAL_REWARD
  );


  return {

    estimatesOnly: false,

    rewardBasis:
      "one_time_initial_membership",

    direct,

    team,


    totalMembers:

      direct.total + team.total,


    totalApproved:

      direct.approved + team.approved,


    totalProjectedReward:

      money(

        direct.projectedReward +

        team.projectedReward

      ),

  };

}


/* ============================================================================
   SHARED EXPORTS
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


/* ============================================================================
   SERVER-ONLY REFERRAL ERROR HANDLING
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


/* ============================================================================
   TRUSTED MEMBER IDENTIFIER
============================================================================ */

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


/* ============================================================================
   RECRUITMENT BONUS PROGRESS

   $100 for every 10 qualifying personal recruits.
============================================================================ */

export function getRecruitmentBonusProgress(
  options = {}
) {

  return calculateRecruitmentBonusProgress(
    options
  );

}


/* ============================================================================
   REFERRAL SERVICE
============================================================================ */

export function createReferralService({

  getClient = async () =>

    (
      await import("./supabase-admin.js")
    ).supabaseAdmin,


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


  /* ==========================================================================
     TIMEOUT VALIDATION
  ========================================================================== */

  if (

    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000

  ) {

    throw new TypeError(
      "Invalid referral timeout."
    );

  }


  /* ==========================================================================
     BOUNDED REQUEST
  ========================================================================== */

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


  /* ==========================================================================
     DATABASE READ
  ========================================================================== */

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


  /* ==========================================================================
     PAGINATED DATABASE READ
  ========================================================================== */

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


  /* ==========================================================================
     SAFE SERVICE WRAPPER
  ========================================================================== */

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


  /* ==========================================================================
     MEMBER CONTEXT
  ========================================================================== */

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


  /* ==========================================================================
     FIND SPONSOR BY SAVED REFERRAL CODE
  ========================================================================== */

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


  /* ==========================================================================
     RESOLVE REFERRAL SPONSOR
  ========================================================================== */

  const resolveReferralSponsor = safe(

    async ({ referralCode }) => {

      const client = await bounded(
        getClient()
      );


      const sponsor = await sponsorByCode(
        client,
        referralCode
      );


      return {

        memberId:
          sponsor.member.id,

        firstName:
          sponsor.member.first_name || "",

        lastName:
          sponsor.member.last_name || "",

        referralCode:

          cleanReferralCode(
            sponsor.member.referral_code
          ),

        canRecruit:

          sponsor.entitlements.canRecruit === true,

        membershipType:

          sponsor.entitlements.membershipType,

      };

    }

  );


  /* ==========================================================================
     LINK REFERRAL

     This records the sponsor relationship.
     Financial rewards are handled separately by verified payments.
  ========================================================================== */

  const linkReferral = safe(

    async ({

      recruitedMemberId,

      sponsorMemberId,

      referralCode,

    }) => {

      const recruit = trustedSignupId(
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


      /* Prevent self-referrals */

      if (sponsor.member.id === recruit) {

        throw referralFailure(

          409,

          "SELF_REFERRAL_NOT_ALLOWED",

          "A member cannot recruit themselves."

        );

      }


      /* Check permanent sponsor relationship */

      const previous = await read(

        client

          .from("clr_referral_links")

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


      if (!previous) {

        if (

          sponsor.entitlements.canRecruit !== true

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

            referrer: sponsor.member,

            referred: member,

          })

        ) {

          throw referralFailure(

            409,

            "SELF_REFERRAL_NOT_ALLOWED",

            "A member cannot recruit themselves."

          );

        }

      }


      /* Save permanent sponsor relationship */

      const result = await bounded(

        client

          .rpc(

            "clr_link_referral",

            {

              p_recruit: recruit,

              p_sponsor: sponsor.member.id,

            }

          )

          .abortSignal(
            AbortSignal.timeout(timeoutMs)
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


      if (result.data?.linked !== true) {

        throw referralUnavailable();

      }


      return {

        linked: true,

        duplicate:

          result.data.duplicate === true,

        recruitedMemberId: recruit,

        sponsorMemberId: sponsor.member.id,

        moneyAwarded: false,

        message:

          "Sponsor relationship saved. Only a qualifying initial regular membership payment can generate one-time referral commissions.",

      };

    }

  );


  /* ==========================================================================
     PERSONAL REFERRAL OVERVIEW

     All referral reads are scoped to the authenticated member's
     direct referrals and second-level team.
  ========================================================================== */

  const getReferralOverview = safe(

    async ({ memberId }) => {

      const owner =
        trustedSignupId(memberId);


      const current =
        await context(owner);


      const client =
        await bounded(getClient());


      /* ======================================================================
         DIRECT REFERRALS
      ====================================================================== */

      const direct = await all(() =>

        client

          .from("clr_referral_links")

          .select("*")

          .eq(
            "referrer_signup_id",
            owner
          )

          .order(
            "recruited_signup_id"
          )

      );


      /* ======================================================================
         SECOND-LEVEL TEAM REFERRALS
      ====================================================================== */

      const teams = [];


      for (

        let offset = 0;

        offset < direct.length;

        offset += 100

      ) {

        const parents = direct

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

              .from("clr_referral_links")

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


      /* ======================================================================
         COMBINE PERSONAL REFERRAL NETWORK
      ====================================================================== */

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


      /* ======================================================================
         LOAD REFERRED MEMBER INFORMATION
      ====================================================================== */

      const members = new Map();


      for (

        let offset = 0;

        offset < links.length;

        offset += 100

      ) {

        const ids = links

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


      /* ======================================================================
         LOAD RECORDED ONE-TIME REFERRAL AWARDS

         Only retrieve awards belonging to the current member.

         Reversed awards are excluded.
         Monthly renewals cannot qualify.
         Founder purchases cannot qualify.
      ====================================================================== */

      const amounts = new Map();


      const awards = await all(() =>

        client

          .from("clr_reward_awards")

          .select(
            "id,recipient_signup_id,award_kind,amount_cents,allocation_id,status,currency"
          )

          .eq(
            "recipient_signup_id",
            owner
          )

          .in(
            "award_kind",
            [
              "direct",
              "second_level",
            ]
          )

          .neq(
            "status",
            "reversed"
          )

          .order("id")

      );


      /* ======================================================================
         MATCH EACH AWARD TO ITS VERIFIED INITIAL ALLOCATION
      ====================================================================== */

      for (

        let i = 0;

        i < awards.length;

        i += 100

      ) {

        const batch = awards.slice(
          i,
          i + 100
        );


        const rows = await read(

          client

            .from("clr_monthly_allocations")

            .select(
              "id,signup_id,is_initial_membership,direct_signup_id,second_level_signup_id,direct_cents,second_level_cents"
            )

            .in(

              "id",

              batch.map(

                award =>
                  award.allocation_id

              )

            )

        );


        const byId = new Map(

          rows.map(row => [

            row.id,

            row,

          ])

        );


        for (const award of batch) {

          const allocation = byId.get(
            award.allocation_id
          );


          const directAward =
            award.award_kind === "direct";


          const cents = directAward

            ? FIRST.directReferralCents

            : FIRST.secondLevelReferralCents;


          if (

            !allocation ||

            allocation.is_initial_membership !== true ||

            award.recipient_signup_id !== owner ||

            award.currency !== "usd" ||

            ![

              "held",

              "available",

              "reserved",

              "processing",

              "paid",

            ].includes(award.status) ||

            ![

              "direct",

              "second_level",

            ].includes(award.award_kind) ||

            (

              directAward

                ? allocation.direct_signup_id

                : allocation.second_level_signup_id

            ) !== owner ||

            Number(

              directAward

                ? allocation.direct_cents

                : allocation.second_level_cents

            ) !== cents ||

            Number(award.amount_cents) !== cents ||

            amounts.has(
              allocation.signup_id
            )

          ) {

            throw referralUnavailable();

          }


          amounts.set(

            allocation.signup_id,

            {

              depth: directAward ? 1 : 2,

              cents,

            }

          );

        }

      }


      /* ======================================================================
         BUILD PERSONAL REFERRAL RECORDS
      ====================================================================== */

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

            id: key,


            recordedRewardCents:

              amounts.get(key)?.depth === link.depth

                ? amounts.get(key).cents

                : 0,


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


            approvalIsDisplayOnly: true,

          };

        }

      );


      /* ======================================================================
         GET VERIFIED REWARD ACCOUNT AND RECRUITMENT BONUS SUMMARY
      ====================================================================== */

      const results = await Promise.allSettled([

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
            result.status !== "fulfilled"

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


      /* ======================================================================
         HISTORICAL OPENING BALANCE

         Keep historical earnings separate from current ledger earnings.
      ====================================================================== */

      const opening =
        account.historicalOpeningBalance;


      const historicalOpeningBalance =

        opening?.memberId === owner &&

        opening.status === "recorded" &&

        opening.currency === "USD" &&

        opening.historicalOnly === true &&

        opening.mergedIntoCurrentLedger === false &&

        opening.payableCents === null &&

        [

          "pending_review",

          "reconciled",

        ].includes(
          opening.reconciliationStatus
        ) &&

        [

          opening.directCents,

          opening.teamCents,

          opening.totalCents,

        ].every(

          value =>

            Number.isSafeInteger(value) &&

            value >= 0

        ) &&

        opening.directCents +

          opening.teamCents ===

          opening.totalCents


          ? {

              status: "recorded",

              memberId: owner,

              currency: "USD",

              directCents:
                opening.directCents,

              teamCents:
                opening.teamCents,

              totalCents:
                opening.totalCents,

              directEarnings:
                opening.directCents / 100,

              teamEarnings:
                opening.teamCents / 100,

              totalEarnings:
                opening.totalCents / 100,

              reconciliationStatus:
                opening.reconciliationStatus,

              historicalOnly: true,

              mergedIntoCurrentLedger: false,

              payableCents: null,

              payoutEligible: null,

            }


          : {

              status:

                opening?.memberId === owner &&

                opening.status === "not_recorded"

                  ? "not_recorded"

                  : "unavailable",

              memberId: owner,

              historicalOnly: true,

              payoutEligible: null,

            };


      /* ======================================================================
         BUILD REFERRAL DISPLAY SUMMARY
      ====================================================================== */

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


      /* ======================================================================
         RETURN AUTHENTICATED MEMBER REFERRAL OVERVIEW
      ====================================================================== */

      return {

        memberId: owner,


        canRecruit:

          current.entitlements.canRecruit === true,


        membershipType:

          current.entitlements.membershipType,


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

            historicalOpeningBalance.directEarnings ??

            null,


          historicalTeamEarnings:

            historicalOpeningBalance.teamEarnings ??

            null,


          historicalTotalReferralEarnings:

            historicalOpeningBalance.totalEarnings ??

            null,


          estimatesOnly: false,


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


  /* ==========================================================================
     RETURN REFERRAL SERVICE
  ========================================================================== */

  return Object.freeze({

    resolveReferralSponsor,

    linkReferral,

    getReferralOverview,

  });

}


/* ============================================================================
   DEFAULT REFERRAL SERVICE INSTANCE
============================================================================ */

const referralService =
  createReferralService();


/* ============================================================================
   SERVER-SIDE EXPORTS
============================================================================ */

export const resolveReferralSponsor =
  referralService.resolveReferralSponsor;


export const linkReferral =
  referralService.linkReferral;


export const getReferralOverview =
  referralService.getReferralOverview;


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default referralService;