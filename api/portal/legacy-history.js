// api/portal/legacy-history.js
//
// CARD LEO REWARDS
// FILE 74 — HISTORICAL MEMBER EARNINGS API

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (value) =>
  typeof value === "string" ? value.trim() : "";

const email = (value) =>
  clean(value).toLowerCase();

const literalPattern = (value) =>
  value.replace(/[\\%_]/g, "\\$&");

/* ==========================================================
   MONEY VALIDATION
========================================================== */

export function storedDollarsToCents(value) {
  if (
    typeof value !== "string" &&
    typeof value !== "number"
  ) {
    return null;
  }

  const text = String(value);

  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    return null;
  }

  const [whole, fraction = ""] = text.split(".");

  const cents =
    BigInt(whole) * 100n +
    BigInt(fraction.padEnd(2, "0"));

  return cents <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(cents)
    : null;
}

/* ==========================================================
   HISTORICAL EARNINGS SUMMARY
========================================================== */

export function summarizeStoredEarnings(member) {
  const directCents = storedDollarsToCents(
    member.direct_referral_earnings
  );

  const teamCents = storedDollarsToCents(
    member.team_referral_earnings
  );

  const totalCents = storedDollarsToCents(
    member.total_referral_earnings
  );

  const sum =
    directCents === null || teamCents === null
      ? null
      : directCents + teamCents;

  return {
    directCents,

    teamCents,

    totalCents,

    breakdownConsistent:
      Number.isSafeInteger(sum) &&
      sum === totalCents,

    // These stored fields may represent the same
    // historical earnings. Keep their values separate.

    storedRewardBalanceCents:
      storedDollarsToCents(member.reward_balance),

    storedAllowanceBalanceCents:
      storedDollarsToCents(member.allowance_balance),

    payableCents: null,

    reconciliationRequired: true,
  };
}

/* ==========================================================
   API HANDLER FACTORY
========================================================== */

export function createLegacyHistoryHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  timeoutMs = 5000,
} = {}) {
  /* ========================================================
     DATABASE READ WITH TIMEOUT
  ======================================================== */

  async function read(query) {
    let timer;

    try {
      const result = await Promise.race([
        Promise.resolve(
          query.abortSignal(
            AbortSignal.timeout(timeoutMs)
          )
        ),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error("timeout")),
            timeoutMs
          );
        }),
      ]);

      if (!result || result.error) {
        throw Error("read unavailable");
      }

      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ========================================================
     REQUEST HANDLER
  ======================================================== */

  return async function handler(req, res) {
    /* ======================================================
       RESPONSE HEADERS
    ====================================================== */

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    /* ======================================================
       REQUEST METHOD
    ====================================================== */

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return res.status(405).json({
        success: false,

        code: "METHOD_NOT_ALLOWED",
      });
    }

    try {
      /* ====================================================
         VERIFY MEMBER AUTHENTICATION
      ==================================================== */

      const context = await authenticate(req);

      const owner = context?.member?.id;

      if (!UUID.test(owner || "")) {
        throw Object.assign(Error(), {
          status: 401,
        });
      }

      if (
        context.entitlements?.canAccessPortal !== true
      ) {
        throw Object.assign(Error(), {
          status: 403,
        });
      }

      /* ====================================================
         REJECT UNSUPPORTED REQUEST PARAMETERS
      ==================================================== */

      if (Object.keys(req.query || {}).length) {
        return res.status(400).json({
          success: false,

          code: "UNSUPPORTED_QUERY",
        });
      }

      /* ====================================================
         INITIALIZE DATABASE CONNECTION
      ==================================================== */

      const client = await getClient();

      /* ====================================================
         LOAD EXISTING MEMBER EARNINGS
      ==================================================== */

      const { data: member } = await read(
        client
          .from("signups")
          .select(
            [
              "id",
              "email",
              "direct_referral_earnings",
              "team_referral_earnings",
              "total_referral_earnings",
              "reward_balance",
              "allowance_balance",
            ].join(",")
          )
          .eq("id", owner)
          .maybeSingle()
      );

      /* ====================================================
         CONFIRM RECORD OWNERSHIP
      ==================================================== */

      if (
        !member ||
        member.id !== owner ||
        email(member.email) !==
          email(context.member.email)
      ) {
        throw Error("identity changed");
      }

      /* ====================================================
         INITIALIZE HISTORICAL REFERRALS
      ==================================================== */

      let referrals = {
        status: "UNAVAILABLE",

        count: null,

        records: [],

        recordsTruncated: false,
      };

      const ownerEmail = email(member.email);

      /* ====================================================
         RECOVER HISTORICAL EMAIL-LINKED REFERRALS
      ==================================================== */

      if (
        ownerEmail &&
        ownerEmail.includes("@")
      ) {
        try {
          /* ================================================
             VERIFY UNIQUE MEMBER EMAIL
          ================================================ */

          const owners = await read(
            client
              .from("signups")
              .select("id")
              .ilike(
                "email",
                literalPattern(ownerEmail)
              )
              .range(0, 1)
          );

          if (
            !Array.isArray(owners.data) ||
            owners.data.length !== 1 ||
            owners.data[0].id !== owner
          ) {
            throw Error("ambiguous email");
          }

          /* ================================================
             LOAD HISTORICAL SIGNUP RELATIONSHIPS
          ================================================ */

          const linked = await read(
            client
              .from("signups")
              .select(
                [
                  "id",
                  "first_name",
                  "last_name",
                  "status",
                  "payment_status",
                  "referral_email",
                  "created_at",
                ].join(","),
                {
                  count: "exact",
                }
              )
              .ilike(
                "referral_email",
                literalPattern(ownerEmail)
              )
              .neq("id", owner)
              .order("id", {
                ascending: true,
              })
              .range(0, 199)
          );

          /* ================================================
             VALIDATE REFERRAL RECORDS
          ================================================ */

          if (
            !Array.isArray(linked.data) ||
            !Number.isSafeInteger(linked.count) ||
            linked.count < linked.data.length ||
            linked.data.some(
              (row) =>
                !UUID.test(row.id || "") ||
                row.id === owner ||
                email(row.referral_email) !== ownerEmail
            ) ||
            new Set(
              linked.data.map((row) => row.id)
            ).size !== linked.data.length
          ) {
            throw Error("invalid records");
          }

          /* ================================================
             NORMALIZE HISTORICAL REFERRALS
          ================================================ */

          referrals = {
            status: "AVAILABLE",

            count: linked.count,

            recordsTruncated:
              linked.count > linked.data.length,

            records: linked.data.map((row) => ({
              signupId: row.id,

              name:
                [
                  clean(row.first_name),

                  clean(row.last_name),
                ]
                  .filter(Boolean)
                  .join(" ") || "Member",

              accountStatus: clean(row.status),

              paymentStatus: clean(
                row.payment_status
              ),

              createdAt: clean(row.created_at),
            })),
          };
        } catch {
          // Historical earnings remain available
          // even when referral history cannot be loaded.
        }
      }

      /* ====================================================
         RETURN HISTORICAL MEMBER DATA
      ==================================================== */

      return res.status(200).json({
        success: true,

        data: {
          memberId: owner,

          source: "legacy_signup_records",

          historicalOnly: true,

          mergedIntoCurrentLedger: false,

          financialAuthority: false,

          earnings: summarizeStoredEarnings(
            member
          ),

          referrals,

          payoutEligible: null,

          providerFundingVerified: false,

          note:
            "Historical totals and saved signup " +
            "referral links are shown separately. " +
            "They may overlap current records and " +
            "are not added to current balances, " +
            "recruit qualification or payouts.",
        },
      });
    } catch (error) {
      /* ====================================================
         HANDLE ERRORS
      ==================================================== */

      const status = [401, 403].includes(
        error?.status
      )
        ? error.status
        : 503;

      return res.status(status).json({
        success: false,

        code:
          status === 401
            ? "SIGN_IN_REQUIRED"
            : status === 403
              ? "MEMBER_ACCESS_DENIED"
              : "LEGACY_HISTORY_UNAVAILABLE",

        message:
          status === 401
            ? "Please sign in."
            : status === 403
              ? "Your account cannot access this information."
              : "Historical information could not be loaded. Please try again.",
      });
    }
  };
}

/* ==========================================================
   DEFAULT VERCEL SERVERLESS EXPORT
========================================================== */

export default createLegacyHistoryHandler();