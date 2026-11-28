// api/referrals/me.js
import { getAuthenticatedMember as verifyAuthenticatedMember } from "../../lib/member-entitlements.js";
import { getReferralOverview as loadReferralOverview, buildReferralUrl } from "../../lib/referrals.js";
import { getRewardDashboard as loadRewardDashboard } from "../../lib/rewards.js";

// File 33: a read-only compatibility endpoint; no signup-counter accounting.
export function createReferralsMeHandler({
  authenticate = verifyAuthenticatedMember,
  getClient = async () => (await import("../../lib/supabase-admin.js")).supabaseAdmin,
  getOverview = loadReferralOverview,
  getDashboard = loadRewardDashboard,
  env = process.env,
} = {}) {
let supabaseAdmin;
const verifiedMembers = new WeakMap();

function unavailable() {
  return Object.assign(new Error("Verified referral information is unavailable."), {
    status: 503, code: "REFERRAL_SERVICE_UNAVAILABLE",
  });
}
function verifiedMoney(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 ||
      !Number.isSafeInteger(Math.round(value * 100)) ||
      Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) throw unavailable();
  return value;
}
function buildSavedReferralLink(member) {
  const code = getMemberReferralCode(member);
  if (!code) return "";
  try {
    const url = new URL(env.CARDLEO_SITE_URL || env.APP_BASE_URL || "https://www.cardleorewards.com");
    if (url.protocol !== "https:" || url.username || url.password) throw unavailable();
    return buildReferralUrl(code, { origin: url.origin });
  } catch { throw unavailable(); }
}

const DIRECT_REFERRAL_REWARD = 7;
const TEAM_REFERRAL_REWARD = 1;
const GROWTH_POOL_REWARD = 2;

const ACTIVE_STATUSES = new Set([
  "active",
  "approved",
  "paid",
  "current",
  "complete",
  "completed",
  "succeeded",
]);

const SESSION_COOKIE_NAMES = [
  "cardleo_session",
  "cardleo_auth",
  "cardleo_portal_session",
  "card_leo_session",
  "member_session",
  "portal_session",
  "session",
];

const TOKEN_COOKIE_NAMES = [
  "cardleo_session_token",
  "session_token",
  "auth_token",
  "login_token",
  "portal_token",
  "token",
];

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
  res.setHeader("Vary", "Cookie, Authorization");
  res.setHeader("CDN-Cache-Control", "no-store");
  res.setHeader("Vercel-CDN-Cache-Control", "no-store");
  return res.end(JSON.stringify(payload));
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeString(value) {
  return String(value ?? "").trim();
}

function normalizeEmail(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeComparable(value) {
  return normalizeString(value)
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactComparable(value) {
  return normalizeComparable(value).replace(/[^a-z0-9@._-]/g, "");
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(value));
}

function moneyAmount(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function formatName(member) {
  const fullName = normalizeString(member?.full_name || member?.fullName);

  if (fullName) return fullName;

  const firstName = normalizeString(member?.first_name || member?.firstName);
  const lastName = normalizeString(member?.last_name || member?.lastName);
  const name = [firstName, lastName].filter(Boolean).join(" ");

  return name || normalizeEmail(member?.email) || "Card Leo Member";
}

function getFirstName(member) {
  return normalizeString(member?.first_name || member?.firstName);
}

function getLastName(member) {
  return normalizeString(member?.last_name || member?.lastName);
}

function isApprovedMember(member) {
  const status = normalizeString(member?.status).toLowerCase();
  const paymentStatus = normalizeString(member?.payment_status).toLowerCase();
  const membershipStatus = normalizeString(member?.membership_status).toLowerCase();
  const approvalStatus = normalizeString(member?.approval_status).toLowerCase();

  return (
    ACTIVE_STATUSES.has(status) ||
    ACTIVE_STATUSES.has(paymentStatus) ||
    ACTIVE_STATUSES.has(membershipStatus) ||
    ACTIVE_STATUSES.has(approvalStatus)
  );
}

function parseCookieHeader(req) {
  const cookieHeader = req?.headers?.cookie || "";

  return String(cookieHeader)
    .split(";")
    .map((cookie) => cookie.trim())
    .filter(Boolean)
    .reduce((cookies, cookie) => {
      const index = cookie.indexOf("=");

      if (index === -1) return cookies;

      const name = cookie.slice(0, index).trim();
      const value = cookie.slice(index + 1).trim();

      if (name) cookies[name] = value;

      return cookies;
    }, {});
}

function decodeCookieValue(value) {
  const raw = String(value || "");

  if (!raw) return "";

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function safeJsonParse(value) {
  try {
    const parsed = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function safeBase64JsonParse(value) {
  const raw = String(value || "");

  if (!raw) return null;

  const attempts = [raw, raw.replace(/-/g, "+").replace(/_/g, "/")];

  for (const attempt of attempts) {
    try {
      const padded = attempt.padEnd(Math.ceil(attempt.length / 4) * 4, "=");
      const decoded = Buffer.from(padded, "base64").toString("utf8");
      const parsed = JSON.parse(decoded);

      if (isObject(parsed)) return parsed;
    } catch {
      // Try next decode format.
    }
  }

  return null;
}

function parseSessionValue(rawValue) {
  const decoded = decodeCookieValue(rawValue);

  if (!decoded) return null;

  const parsedJson = safeJsonParse(decoded);
  if (isObject(parsedJson)) return parsedJson;

  const parsedBase64 = safeBase64JsonParse(decoded);
  if (isObject(parsedBase64)) return parsedBase64;

  return null;
}

function readSessionCookie(req) {
  const cookies = parseCookieHeader(req);

  for (const name of SESSION_COOKIE_NAMES) {
    const raw = cookies[name];

    if (!raw) continue;

    const parsed = parseSessionValue(raw);

    if (isObject(parsed)) {
      return {
        name,
        raw,
        value: parsed,
      };
    }
  }

  return null;
}

function readTokenCookie(req) {
  const cookies = parseCookieHeader(req);

  for (const name of TOKEN_COOKIE_NAMES) {
    const raw = cookies[name];

    if (!raw) continue;

    const token = normalizeString(decodeCookieValue(raw));

    if (token) {
      return {
        name,
        token,
      };
    }
  }

  return null;
}

function getSessionIdentity(req) {
  const sessionCookie = readSessionCookie(req);
  const tokenCookie = readTokenCookie(req);
  const session = sessionCookie?.value || {};

  const member = isObject(session.member) ? session.member : {};
  const profile = isObject(session.profile) ? session.profile : {};
  const user = isObject(session.user) ? session.user : {};
  const userMetadata = isObject(user.user_metadata) ? user.user_metadata : {};

  // Legacy parsing utility only; request query parameters never choose identity.

  const ids = [
    session.signupId,
    session.signup_id,
    session.memberId,
    session.member_id,
    session.id,

    member.id,
    member.signupId,
    member.signup_id,
    member.memberId,
    member.member_id,

    profile.id,
    profile.signupId,
    profile.signup_id,
    profile.memberId,
    profile.member_id,

    userMetadata.signupId,
    userMetadata.signup_id,
    userMetadata.memberId,
    userMetadata.member_id,

    user.id,
  ]
    .map(normalizeString)
    .filter(Boolean);

  const emails = [
    session.email,
    session.userEmail,
    member.email,
    profile.email,
    user.email,
    userMetadata.email,
  ]
    .map(normalizeEmail)
    .filter(Boolean);

  const token =
    normalizeString(tokenCookie?.token) ||
    normalizeString(
      session.token ||
        session.sessionToken ||
        session.session_token ||
        session.authToken ||
        session.auth_token ||
        session.loginToken ||
        session.login_token ||
        session.portalToken ||
        session.portal_token ||
        session.session?.token ||
        session.session?.access_token
    ) ||
    normalizeString(req.headers.authorization).replace(/^Bearer\s+/i, "");

  return {
    ids: Array.from(new Set(ids)),
    emails: Array.from(new Set(emails)),
    token,
    sessionCookieName: sessionCookie?.name || "",
    tokenCookieName: tokenCookie?.name || "",
  };
}

function isMissingOptionalColumn(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();
  const details = String(error?.details || "").toLowerCase();

  return (
    code === "42703" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    message.includes("does not exist") ||
    message.includes("schema cache") ||
    message.includes("could not find") ||
    details.includes("does not exist") ||
    details.includes("schema cache") ||
    details.includes("could not find")
  );
}

async function findMemberByToken(token) {
  throw Object.assign(new Error("Use the shared verified session service."), {
    status: 401, code: "LEGACY_AUTH_LOOKUP_DISABLED",
  });
}

async function findMemberById(id) {
  if (!id) return null;

  const { data, error } = await supabaseAdmin
    .from("signups")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) throw error;

  return data?.id ? data : null;
}

async function findMemberByEmail(email) {
  throw Object.assign(new Error("Email alone is not an authenticated identity."), {
    status: 401, code: "LEGACY_AUTH_LOOKUP_DISABLED",
  });
}

async function findCurrentMember(req) {
  const context = await authenticate(req);
  const e = context?.entitlements;
  if (!context?.member?.id || !isObject(e) || !["regular", "founder"].includes(e.membershipType) ||
      ["canRecruit", "canAccessPortal", "membershipActive", "isLifetimeFounder", "requiresMonthlyPayment"]
        .some(key => typeof e[key] !== "boolean")) throw unavailable();
  supabaseAdmin ||= await getClient();
  const row = await findMemberById(context.member.id);
  if (!row || row.id !== context.member.id) throw unavailable();
  for (const field of ["status", "payment_status", "membership_status"]) {
    if (normalizeString(row[field]).toLowerCase() !== normalizeString(context.member[field]).toLowerCase()) throw unavailable();
  }
  const member = { ...row };
  verifiedMembers.set(member, e);
  if (e.membershipType === "founder") {
    member.state = e.founderState;
    if (e.isLifetimeFounder && e.membershipActive && e.canRecruit && e.canAccessPortal) {
      member.status = "active"; member.payment_status = "paid"; member.membership_status = "active";
    }
  }
  return member;
}

async function getAllMembers() {
  throw unavailable(); // Never scan the complete signup directory for this API.
}

function getReferralEmail(member) {
  return normalizeEmail(
    member?.referral_email ||
      member?.referralEmail ||
      member?.sponsor_email ||
      member?.sponsorEmail ||
      ""
  );
}

function getReferralName(member) {
  return normalizeString(
    member?.referral_name ||
      member?.referralName ||
      member?.sponsor_name ||
      member?.sponsorName ||
      ""
  );
}

function getReferralCode(member) {
  return normalizeString(
    member?.referral_code ||
      member?.referralCode ||
      member?.sponsor_code ||
      member?.sponsorCode ||
      ""
  );
}

function getMemberReferralCode(member) {
  return normalizeString(member?.referral_code);
}

function getMemberAliases(member) {
  return [normalizeString(member?.id), getMemberReferralCode(member)].filter(Boolean);
}

function getReferralValues(member) {
  const values = [
    getReferralEmail(member),
    getReferralName(member),
    getReferralCode(member),
    member?.sponsor,
    member?.sponsor_id,
    member?.sponsorId,
    member?.referred_by,
    member?.referredBy,
    member?.referred_by_email,
    member?.referredByEmail,
    member?.upline_email,
    member?.uplineEmail,
  ];

  return Array.from(
    new Set(
      values
        .map((value) => normalizeString(value))
        .filter(Boolean)
    )
  );
}

function valuesMatch(value, alias) {
  const cleanValue = normalizeComparable(value);
  const cleanAlias = normalizeComparable(alias);
  const compactValue = compactComparable(value);
  const compactAlias = compactComparable(alias);

  if (!cleanValue || !cleanAlias) return false;

  if (cleanValue === cleanAlias) return true;
  if (compactValue && compactAlias && compactValue === compactAlias) return true;

  return false;
}

function matchesReferrer(member, referrer) {
  return Boolean(member && referrer && member.recruited_signup_id !== referrer.id &&
    normalizeString(member.referrer_signup_id) === normalizeString(referrer.id));
}

function uniqueMembersByIdOrEmail(members) {
  const seen = new Set();

  return members.filter((member) => {
    const key = normalizeString(member?.id) || normalizeEmail(member?.email);

    if (!key || seen.has(key)) return false;

    seen.add(key);
    return true;
  });
}

function buildReferralRow(member, options = {}) {
  const amount = moneyAmount(options.amount);
  const level = options.level || "direct";
  const through = options.through || null;
  const approved = isApprovedMember(member);

  return {
    id: normalizeString(member.id),
    name: formatName(member),
    full_name: formatName(member),
    email: normalizeEmail(member.email),
    phone: normalizeString(member.phone),
    status: approved ? "approved" : "pending",
    statusLabel: approved ? "Approved" : "Pending",
    payment_status: normalizeString(member.payment_status),
    membership_status: normalizeString(member.membership_status),
    approval_status: normalizeString(member.approval_status),
    level,
    type: level,
    amount: null,
    reward_amount: null,
    earned: null,
    rewardAmountAvailable: false,
    approvalIsDisplayOnly: true,
    reward_basis: "per_verified_monthly_payment",
    note:
      level === "team"
        ? through
          ? `${through.name} referred ${formatName(member)}`
          : "Team referral through Member B"
        : `Direct referral: ${formatName(member)}`,
    referred_through_email: through?.email || "",
    referred_through_name: through?.name || "",
    referral_email: getReferralEmail(member),
    referral_name: getReferralName(member),
    referral_code: getReferralCode(member),
    created_at: member.created_at || member.createdAt || null,
    joined_at: member.created_at || member.createdAt || null,
  };
}

function buildTowerFloors({ directRows, teamRows }) {
  const floors = [];
  let floorNumber = 1;

  directRows.forEach((row) => {
    floors.push({
      floor: floorNumber,
      label: "Member A referred Member B",
      name: row.name,
      email: row.email,
      status: row.status === "approved" ? "approved" : "pending",
      amount: null,
      earningsVerifiedForThisFloor: false,
      type: "direct",
      description: `${row.name} joined from your referral link.`,
    });

    floorNumber += 1;
  });

  teamRows.forEach((row) => {
    floors.push({
      floor: floorNumber,
      label: "Member B referred Member C",
      name: row.name,
      email: row.email,
      status: row.status === "approved" ? "approved" : "pending",
      amount: null,
      earningsVerifiedForThisFloor: false,
      type: "team",
      description: `${row.referred_through_name || row.referred_through_email} referred ${row.name}.`,
    });

    floorNumber += 1;
  });

  while (floors.length < 12) {
    floors.push({
      floor: floorNumber,
      label: "Open Floor",
      name: "Open Floor",
      email: "",
      status: "locked",
      amount: 0,
      type: "locked",
      description: "Open referral tower slot.",
    });

    floorNumber += 1;
  }

  return floors.slice(0, 12);
}

async function saveCalculatedTotals(member, summary) {
  // Retained compatibility name; calculated signup counters cannot create money.
  throw Object.assign(new Error("Referral GET requests cannot write financial balances."), {
    status: 409, code: "CALCULATED_REFERRAL_WRITES_DISABLED",
  });
}

function getMonthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit",
    timeZone: "America/New_York" }).formatToParts(date);
  return `${parts.find(p => p.type === "year").value}-${parts.find(p => p.type === "month").value}`;
}
function getMonthLabel(date = new Date()) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric",
    timeZone: "America/New_York" }).format(date);
}
function buildDebugChain(members) {
  // Only callers' already-verified network rows; no hard-coded personal accounts.
  return members.map(member => ({ id: member.id, name: formatName(member),
    status: member.status, level: member.level, financialAuthority: false }));
}

async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { success: false, ok: false, message: "Method not allowed. Use GET." });
  }
  try {
    const debug = ["true", "1"].includes(normalizeString(req.query?.debug).toLowerCase());
    const currentMember = await findCurrentMember(req);
    const e = verifiedMembers.get(currentMember);
    if (!e.canAccessPortal || !e.canRecruit || !e.membershipActive ||
        (e.membershipType === "founder" && !e.isLifetimeFounder)) {
      const founder = e.membershipType === "founder";
      const requiresPayment = !founder && e.canAccessPortal && e.requiresMonthlyPayment && !e.membershipActive;
      return sendJson(res, 403, { success: false, ok: false, authenticated: true,
        code: "MEMBERSHIP_NOT_ACTIVE", message: "Your membership does not currently allow referral access.",
        requiresPayment, requires_payment: requiresPayment, teamRelationshipsPreserved: true,
        redirectTo: founder ? "/founders.html" : "/signup.html?status=payment_required" });
    }
    const [overview, dashboard] = await Promise.all([
      getOverview({ memberId: currentMember.id }),
      getDashboard({ memberId: currentMember.id }, { recentLimit: 12 }),
    ]);
    const a = dashboard?.account;
    if (overview?.memberId !== currentMember.id || overview.canRecruit !== true ||
        overview.membershipType !== e.membershipType || !Array.isArray(overview.referrals) ||
        overview.recruitmentBonus?.memberId !== currentMember.id ||
        normalizeString(overview.referralCode).toLowerCase() !== getMemberReferralCode(currentMember).toLowerCase() ||
        dashboard?.ledgerSource !== "clr" || dashboard.historicalOnly !== false ||
        a?.memberId !== currentMember.id || !dashboard.entitlements ||
        ["membershipType", "isLifetimeFounder", "membershipActive", "canRecruit", "canAccessPortal"]
          .some(k => dashboard.entitlements[k] !== e[k])) throw unavailable();
    const directEarnings = verifiedMoney(a.totalDirectReferralEarned);
    const teamEarnings = verifiedMoney(a.totalOverrideEarned);
    if (directEarnings !== overview.summary.directEarnings || teamEarnings !== overview.summary.teamEarnings) throw unavailable();
    const bonus = verifiedMoney(a.totalRecruitmentBonusEarned);
    const poolPending = verifiedMoney(a.companyBuildingPending);
    const poolPaid = verifiedMoney(a.companyBuildingReleased);
    const totalRewardsEarned = verifiedMoney(a.totalRewardsEarned);
    const totalRewardsPaid = verifiedMoney(a.totalRewardsPaid);
    const totals = a.rewardTotalsCentsByStatus;
    for (const key of ["held", "available", "reserved", "processing", "paid", "reversed"]) {
      if (!Number.isSafeInteger(totals?.[key]) || totals[key] < 0) throw unavailable();
    }
    const directLinks = overview.referrals.filter(row => row.relationship === "direct");
    const parentIds = new Set(directLinks.map(row => row.recruited_signup_id));
    const seen = new Set();
    for (const row of overview.referrals) {
      if (!row.recruited_signup_id || row.recruited_signup_id === currentMember.id ||
          seen.has(row.recruited_signup_id) || !["direct", "team"].includes(row.relationship) ||
          (row.relationship === "direct" && row.referrer_signup_id !== currentMember.id) ||
          (row.relationship === "team" && (!parentIds.has(row.referrer_signup_id) ||
            row.second_level_referrer_signup_id !== currentMember.id))) throw unavailable();
      seen.add(row.recruited_signup_id);
    }
    const memberFromLink = row => ({ id: row.recruited_signup_id,
      first_name: row.first_name, last_name: row.last_name, email: row.email,
      status: row.accountStatus, payment_status: row.payment_status,
      membership_status: row.membership_status, created_at: row.created_at });
    const directReferrals = directLinks.map(memberFromLink);
    const parents = new Map(directReferrals.map(member => [member.id, member]));
    const directRows = directReferrals.map(member => buildReferralRow(member, { level: "direct" }));
    const teamRows = overview.referrals.filter(row => row.relationship === "team").map(row => {
      const through = parents.get(row.referrer_signup_id);
      return buildReferralRow(memberFromLink(row), { level: "team", through: through
        ? { email: normalizeEmail(through.email), name: formatName(through) } : null });
    });
    const approvedDirectCount = directRows.filter(row => row.status === "approved").length;
    const approvedTeamCount = teamRows.filter(row => row.status === "approved").length;
    const referrals = [...directRows, ...teamRows];
    const totalEarned = moneyAmount((directEarnings * 100 + teamEarnings * 100) / 100);
    const growthPoolCredit = verifiedMoney(poolPending + poolPaid);
    const available = totals.available / 100;
    const summary = {
      totalReferrals: referrals.length, total_referrals: referrals.length,
      approvedReferrals: approvedDirectCount + approvedTeamCount,
      approved_referrals: approvedDirectCount + approvedTeamCount,
      pendingReferrals: referrals.length - approvedDirectCount - approvedTeamCount,
      pending_referrals: referrals.length - approvedDirectCount - approvedTeamCount,
      directReferrals: directRows.length, direct_referrals: directRows.length,
      approvedDirectReferrals: approvedDirectCount, approved_direct_referrals: approvedDirectCount,
      teamReferrals: teamRows.length, team_referrals: teamRows.length,
      approvedTeamReferrals: approvedTeamCount, approved_team_referrals: approvedTeamCount,
      directEarnings, direct_earnings: directEarnings, teamEarnings, team_earnings: teamEarnings,
      growthPoolCredit, growth_pool_credit: growthPoolCredit,
      growthPoolCreditIsAwardedFounderShare: true,
      companyPoolContributionsIncluded: false,
      totalEarned, total_earned: totalEarned,
      totalRecruitmentBonusEarned: bonus,
      totalRewardsEarned, totalRewardsPaid,
      allowanceBalance: available, allowance_balance: available,
      rewardBalance: available, reward_balance: available,
      accountCredit: teamEarnings, account_credit: teamEarnings,
      accountCreditIsSpendableBalance: false,
      heldRewardsBalance: totals.held / 100,
      reservedRewardsBalance: totals.reserved / 100,
      processingRewardsBalance: totals.processing / 100,
      membershipType: e.membershipType, isLifetimeFounder: e.isLifetimeFounder,
      payoutEligible: null, payoutVerificationRequired: true,
      earningsIncludeHeldAwards: true, approvalIsDisplayOnly: true,
      periodBasis: "lifetime", ledgerSource: "clr",
    };
    const tower = {
      directRewardAmount: DIRECT_REFERRAL_REWARD, direct_reward_amount: DIRECT_REFERRAL_REWARD,
      teamRewardAmount: TEAM_REFERRAL_REWARD, team_reward_amount: TEAM_REFERRAL_REWARD,
      growthPoolRewardAmount: GROWTH_POOL_REWARD, growth_pool_reward_amount: GROWTH_POOL_REWARD,
      growthPoolAmountIsCompanyContributionPerMonthlyPayment: true,
      rewardBasis: "per_verified_monthly_payment",
      floors: buildTowerFloors({ directRows, teamRows }),
    };
    const now = new Date();
    return sendJson(res, 200, {
      success: true, ok: true, authenticated: true, message: "Referral totals loaded.",
      month_key: getMonthKey(now), month_label: getMonthLabel(now),
      monthFieldsAreDisplayOnly: true, periodBasis: "lifetime",
      entitlements: { ...e, payoutEligible: null, requiresPayoutChecks: true },
      teamRelationshipsPreserved: true,
      reward_rules: {
        direct_referral_label: "Member A referred Member B", direct_referral_amount: DIRECT_REFERRAL_REWARD,
        team_referral_label: "Member B referred Member C", team_referral_amount: TEAM_REFERRAL_REWARD,
        growth_pool_amount: GROWTH_POOL_REWARD,
        growth_pool_basis: "$2 company pool contribution per verified $20 monthly payment; not a personal signup credit.",
        recruitment_bonus_amount: 100, recruitment_bonus_every_qualified_recruits: 10,
        founder_pool_payout_interval_months: 3,
        total_formula: "Recorded direct awards + recorded second-level awards. Recruitment bonuses and awarded founder shares are shown separately.",
        payout_requirements: "30-day hold, four qualifying personal recruits, and verified payout processing.",
      },
      member: {
        id: currentMember.id, name: formatName(currentMember), full_name: formatName(currentMember),
        email: normalizeEmail(currentMember.email), status: currentMember.status,
        payment_status: currentMember.payment_status, membership_status: currentMember.membership_status,
        approval_status: currentMember.approval_status || "",
        membershipType: e.membershipType, isLifetimeFounder: e.isLifetimeFounder,
        founderState: e.founderState, founderSeatNumber: e.founderSeatNumber,
        monthlyFeeAmount: e.membershipType === "founder" ? 0 : 20,
        activationFeeAmount: e.membershipType === "founder" ? 0 : 25,
        referralCode: getMemberReferralCode(currentMember), referralLink: buildSavedReferralLink(currentMember),
      },
      summary, stats: summary,
      recruitmentBonus: overview.recruitmentBonus,
      founderPool: { awarded: growthPoolCredit, pending: poolPending, paid: poolPaid,
        payoutIntervalMonths: 3, projectedPayout: null, payoutVerificationRequired: true },
      referrals, recentReferrals: referrals.slice(0, 12), recent_referrals: referrals.slice(0, 12),
      direct_referrals: directRows, directReferrals: directRows,
      team_referrals: teamRows, teamReferrals: teamRows, tower,
      debug: debug ? { scope: "authenticated_member_network", readOnly: true, financialSource: "clr",
        current_member: { email: normalizeEmail(currentMember.email), name: formatName(currentMember) },
        chain: buildDebugChain(referrals) } : undefined,
    });
  } catch (error) {
    const requestedStatus = Number(error?.status);
    const status = [401, 403, 503].includes(requestedStatus) ? requestedStatus : 503;
    return sendJson(res, status, { success: false, ok: false,
      authenticated: status === 401 ? false : undefined,
      code: status === 401 ? "AUTH_REQUIRED" : "REFERRAL_SERVICE_UNAVAILABLE",
      message: status === 401 ? "Please sign in to view your referrals."
        : status === 403 ? "Your membership does not allow this request."
        : "Unable to verify your referral totals right now. Please try again." });
  }
}
return handler;
}

export default createReferralsMeHandler();