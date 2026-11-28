/**
 * File 45 — Card Leo Rewards nightly new-members report.
 * GET or POST /api/cron/nightly-new-members-email
 * Authorization: Bearer <CRON_SECRET> (at least 32 characters).
 * Optional query: dryRun=1. No recipient/date/member overrides.
 * Required: ADMIN_REPORT_EMAIL (or existing CARDLEO_ADMIN_EMAIL/SUPPORT_EMAIL),
 * RESEND_API_KEY, optional EMAIL_FROM. Uses America/New_York.
 * Reads membership/ledger records; never charges, awards or pays members.
 */
import { createHash, timingSafeEqual } from "node:crypto";

const TIME_ZONE = "America/New_York";

const DEFAULT_FROM_EMAIL =
  "Card Leo Rewards <noreply@cardleorewards.com>";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AWARD_STATUSES = [
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
];

const text = (value) =>
  typeof value === "string" ? value.trim() : "";

const digest = (value) =>
  createHash("sha256").update(value).digest();

class ReportError extends Error {
  constructor(status, code, message) {
    super(message);

    this.status = status;
    this.code = code;
  }
}

function fail(code = "REPORT_UNAVAILABLE") {
  return new ReportError(
    503,
    code,
    "The report could not verify its records. No success was recorded."
  );
}

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]
  );
}

function titleCase(value) {
  return (
    text(value)
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase()) ||
    "Unknown"
  );
}

function formatDateTime(value) {
  const date = new Date(value);

  return value && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: TIME_ZONE,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date)
    : "—";
}

function money(cents) {
  return cents == null
    ? "Not verified"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(cents / 100);
}

function email(value) {
  const normalized = text(value).toLowerCase();

  return normalized.length <= 254 &&
    /^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(normalized)
    ? normalized
    : "";
}

function cents(value) {
  if (
    !/^[1-9]\d*$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw fail();
  }

  return Number(value);
}

function add(left, right) {
  const value = left + right;

  if (!Number.isSafeInteger(value)) {
    throw fail();
  }

  return value;
}

function authorize(req, env) {
  const secret = text(env.CRON_SECRET);

  if (secret.length < 32) {
    throw new ReportError(
      503,
      "CRON_NOT_CONFIGURED",
      "Configure a CRON_SECRET of at least 32 characters."
    );
  }

  const value =
    req.headers?.authorization ??
    req.headers?.Authorization;

  const match =
    typeof value === "string"
      ? /^Bearer ([^\s]+)$/.exec(value)
      : null;

  if (
    !match ||
    !timingSafeEqual(
      digest(match[1]),
      digest(secret)
    )
  ) {
    throw new ReportError(
      401,
      "CRON_AUTH_REQUIRED",
      "Valid cron authorization is required."
    );
  }
}

export function getTodayRangeEastern(timestamp) {
  const end = new Date(timestamp);

  if (!Number.isFinite(end.getTime())) {
    throw fail();
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(end);

  const date = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  const dayKey =
    `${date.year}-${date.month}-${date.day}`;

  // Eastern midnight is 04:00 or 05:00 UTC,
  // including daylight-saving transition dates.
  const guess = Date.parse(
    `${dayKey}T04:00:00.000Z`
  );

  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date(guess))
  );

  const start = new Date(
    guess + (hour === 0 ? 0 : 3600000)
  );

  return {
    start,
    end,
    dayKey,

    label: new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      weekday: "long",
      dateStyle: undefined,
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(end),
  };
}

function getFullName(member) {
  return (
    [
      text(member.first_name),
      text(member.last_name),
    ]
      .filter(Boolean)
      .join(" ") ||
    "Card Leo Member"
  );
}

function getReferralDisplay(member) {
  // A member's own referral_code does not establish
  // who referred them.
  return (
    text(member.referral_email) ||
    text(member.referral_name) ||
    text(member.sponsor_email) ||
    text(member.sponsor_name) ||
    "Not included in this report"
  );
}

function membershipLabel(member) {
  if (!member.verified) {
    return "Not verified — review required";
  }

  const entitlement = member.verified;

  if (entitlement.isLifetimeFounder) {
    return (
      `Lifetime founder · ${entitlement.founderState}` +
      ` · seat ${entitlement.founderSeatNumber}`
    );
  }

  return "Regular membership";
}

function reportLines({
  members,
  summary,
  range,
  financial,
}) {
  const lines = [
    "Card Leo Rewards — Nightly New Members Report",

    `Date: ${range.label}`,

    `Window: ${formatDateTime(range.start)} – ` +
      `${formatDateTime(range.end)} (${TIME_ZONE})`,

    `Registered accounts overall: ${summary.registeredAccounts}`,

    `New signups in window: ${summary.total}`,

    `Verified benefits active among new signups: ${summary.active}`,

    `Benefits inactive among verified new signups: ${summary.inactive}`,

    `New signups requiring verification: ${summary.unverified}`,

    `Referred new signups (saved referral links): ${summary.referred}`,

    `Verified lifetime founders among new signups: ${summary.founders}`,

    "",

    `Configured Stripe environment: ${financial.environment}`,

    `Held awards: ${money(financial.balances?.held)}`,

    `Available awards: ${money(financial.balances?.available)}`,

    `Reserved awards: ${money(financial.balances?.reserved)}`,

    `Processing awards: ${money(financial.balances?.processing)}`,

    `Paid award ledger status: ${money(financial.balances?.paid)}`,

    `Reversed awards (excluded from earnings): ${money(
      financial.balances?.reversed
    )}`,

    "Held awards are not spendable. Release requires the saved 30-day hold and recruit requirements.",

    "This is a read-only database report, not a bank/provider reconciliation or payout instruction.",

    "",

    "Regular membership: $25 enrollment once and $20 monthly. Enrollment does not fund rewards.",

    "Verified $20 monthly allocation: $7 direct, $1 second-level, $2 shared founder pool, $10 Card Leo.",

    "Recruitment bonus: $100 per additional 10 qualifying personal recruits; renewals are not new recruits.",

    "Lifetime founder: $1,000 once replaces the founder's own $25 enrollment and $20 monthly charges.",

    "Founder limit: 100 per state. Founders can still recruit and earn referral rewards.",

    "Founder pool distributions: every three months, subject to approved policy and eligible shares.",

    "No projected founder income is calculated. No team members are removed by this report.",

    "",
  ];

  if (!members.length) {
    lines.push(
      "No new members signed up in this reporting window."
    );
  }

  members.forEach((member, index) => {
    lines.push(
      `${index + 1}. ${getFullName(member)}`,

      `Email: ${email(member.email) || "—"}`,

      `Phone: ${text(member.phone) || "—"}`,

      `Joined: ${formatDateTime(member.created_at)}`,

      `Membership: ${membershipLabel(member)}`,

      `Benefits: ${
        member.verified
          ? member.verified.canUseBenefits
            ? "Active"
            : "Inactive"
          : "Not verified"
      }`,

      `Stored payment status (not a receipt): ${titleCase(
        member.payment_status
      )}`,

      `Stored membership status: ${titleCase(
        member.membership_status
      )}`,

      `Referral: ${getReferralDisplay(member)}`,

      `Recorded earnings, including held: ${money(
        member.earningsCents
      )}`,

      ""
    );
  });

  return lines;
}

export function buildReportEmail(report) {
  const lines = reportLines(report);

  const rows = report.members
    .map(
      (member) => `
        <tr>
          <td>
            ${escapeHtml(getFullName(member))}
            <br>
            ${escapeHtml(email(member.email))}
          </td>

          <td>
            ${escapeHtml(text(member.phone) || "—")}
          </td>

          <td>
            ${escapeHtml(titleCase(member.payment_status))}
          </td>

          <td>
            ${escapeHtml(membershipLabel(member))}
            <br>
            Benefits:
            ${escapeHtml(
              member.verified
                ? member.verified.canUseBenefits
                  ? "Active"
                  : "Inactive"
                : "Not verified"
            )}
          </td>

          <td>
            ${escapeHtml(getReferralDisplay(member))}
          </td>

          <td>
            ${escapeHtml(formatDateTime(member.created_at))}
          </td>

          <td>
            ${escapeHtml(money(member.earningsCents))}
          </td>
        </tr>
      `
    )
    .join("");

  return {
    subject:
      "Card Leo Rewards Nightly New Members Report - " +
      report.range.label,

    text: lines.join("\n"),

    html: `
      <!doctype html>
      <html>
        <head>
          <meta charset="utf-8">

          <style>
            body {
              margin: 0;
              background: #050505;
              color: #f8f3e7;
              font-family: Arial, Helvetica, sans-serif;
            }

            .card {
              max-width: 1100px;
              margin: 24px auto;
              padding: 24px;
              background: #0d0d0d;
              border: 1px solid #3a2c12;
              border-radius: 22px;
            }

            h1,
            th {
              color: #e7b64f;
            }

            p {
              line-height: 1.6;
            }

            table {
              width: 100%;
              border-collapse: collapse;
            }

            td,
            th {
              padding: 12px;
              text-align: left;
              border-bottom: 1px solid #3a2c12;
              vertical-align: top;
            }
          </style>
        </head>

        <body>
          <main class="card">
            <h1>
              Card Leo Rewards
              <br>
              Nightly New Members Report
            </h1>

            ${lines
              .slice(
                1,
                lines.indexOf(
                  "1. " +
                    getFullName(report.members[0] || {})
                ) < 0
                  ? lines.length
                  : lines.indexOf(
                      "1. " +
                        getFullName(report.members[0])
                    )
              )
              .filter(Boolean)
              .map(
                (line) =>
                  `<p>${escapeHtml(line)}</p>`
              )
              .join("")}

            <table>
              <thead>
                <tr>
                  ${[
                    "Member",
                    "Phone",
                    "Stored payment",
                    "Membership",
                    "Referral",
                    "Joined",
                    "Recorded earnings",
                  ]
                    .map(
                      (label) =>
                        `<th>${label}</th>`
                    )
                    .join("")}
                </tr>
              </thead>

              <tbody>
                ${
                  rows ||
                  '<tr><td colspan="7">No new signups in this window.</td></tr>'
                }
              </tbody>
            </table>

            <p>
              Counts and balances are independent database
              reads, not an atomic financial snapshot.
            </p>
          </main>
        </body>
      </html>
    `,
  };
}

export function createNightlyNewMembersHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getEntitlements = async (id) =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(id),

  fetchImpl = globalThis.fetch,

  now = () => Date.now(),

  timeoutMs = 5000,

  runBudgetMs = 25000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000 ||
    !Number.isInteger(runBudgetMs) ||
    runBudgetMs < timeoutMs ||
    runBudgetMs > 50000
  ) {
    throw new TypeError(
      "Invalid report timeout configuration."
    );
  }

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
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
      "Vary",
      "Authorization"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    const respond = (status, body) =>
      res.status(status).json(body);

    if (
      !["GET", "POST"].includes(req.method)
    ) {
      res.setHeader(
        "Allow",
        "GET, POST"
      );

      return respond(405, {
        success: false,
        ok: false,
        code: "METHOD_NOT_ALLOWED",
      });
    }

    const started = Date.now();

    const bounded = async (operation) => {
      const remaining = Math.min(
        timeoutMs,
        runBudgetMs - (Date.now() - started)
      );

      if (remaining <= 0) {
        throw fail("REPORT_TIMEOUT");
      }

      let timer;

      try {
        return await Promise.race([
          Promise.resolve(operation),

          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  fail("REPORT_TIMEOUT")
                ),
              remaining
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      authorize(req, env);

      const query = req.query || {};

      if (
        Object.keys(query).some(
          (key) => key !== "dryRun"
        ) ||
        (
          query.dryRun != null &&
          query.dryRun !== "1"
        ) ||
        (
          req.body != null &&
          (
            typeof req.body !== "object" ||
            Array.isArray(req.body) ||
            Object.keys(req.body).length
          )
        )
      ) {
        throw new ReportError(
          400,
          "INVALID_REPORT_REQUEST",
          "Only the optional dryRun=1 query is supported."
        );
      }

      const dryRun =
        query.dryRun === "1";

      const to = email(
        env.ADMIN_REPORT_EMAIL ||
          env.CARDLEO_ADMIN_EMAIL ||
          env.SUPPORT_EMAIL
      );

      const from =
        text(env.EMAIL_FROM) ||
        DEFAULT_FROM_EMAIL;

      const fromAddress =
        from.match(/<([^<>]+)>$/)?.[1] ||
        from;

      if (
        !to ||
        !email(fromAddress) ||
        /[\r\n]/.test(from)
      ) {
        throw new ReportError(
          503,
          "REPORT_EMAIL_NOT_CONFIGURED",
          "Configure a valid report recipient and EMAIL_FROM."
        );
      }

      if (
        !dryRun &&
        !text(env.RESEND_API_KEY)
      ) {
        throw new ReportError(
          503,
          "EMAIL_NOT_CONFIGURED",
          "Configure RESEND_API_KEY before sending reports."
        );
      }

      const range =
        getTodayRangeEastern(now());

      const client =
        await bounded(getClient());

      const read = async (queryBuilder) => {
        const result = await bounded(
          queryBuilder.abortSignal(
            AbortSignal.timeout(timeoutMs)
          )
        );

        if (result.error) {
          throw fail();
        }

        return result;
      };

      const [
        newRows,
        total,
        configResult,
      ] = await Promise.all([
        read(
          client
            .from("signups")
            .select(
              "id,first_name,last_name,email,phone," +
                "created_at,payment_status," +
                "membership_status,status"
            )
            .gte(
              "created_at",
              range.start.toISOString()
            )
            .lte(
              "created_at",
              range.end.toISOString()
            )
            .order("created_at", {
              ascending: false,
            })
            .order("id", {
              ascending: true,
            })
            .limit(201)
        ),

        read(
          client
            .from("signups")
            .select("id", {
              count: "exact",
              head: true,
            })
        ),

        read(
          client
            .from(
              "clr_program_configuration"
            )
            .select(
              "expected_stripe_livemode"
            )
            .eq("id", 1)
            .maybeSingle()
        ),
      ]);

      if (
        !Array.isArray(newRows.data) ||
        newRows.data.length > 200 ||
        !Number.isSafeInteger(total.count) ||
        total.count < newRows.data.length ||
        !configResult.data
      ) {
        throw fail(
          "REPORT_LIMIT_OR_CONFIGURATION"
        );
      }

      const members =
        newRows.data.map((row) => {
          if (!UUID.test(text(row.id))) {
            throw fail();
          }

          return {
            ...row,
            verified: null,
            earningsCents: null,
          };
        });

      if (
        new Set(
          members.map((row) => row.id)
        ).size !== members.length
      ) {
        throw fail();
      }

      if (members.length) {
        const links = await read(
          client
            .from("clr_referral_links")
            .select(
              "recruited_signup_id,referrer_signup_id"
            )
            .in(
              "recruited_signup_id",
              members.map(
                (member) => member.id
              )
            )
            .limit(201)
        );

        if (
          !Array.isArray(links.data) ||
          links.data.length > members.length
        ) {
          throw fail();
        }

        const byRecruit = new Map();

        for (const link of links.data) {
          if (
            !members.some(
              (member) =>
                member.id ===
                link.recruited_signup_id
            ) ||
            !UUID.test(
              text(
                link.referrer_signup_id
              )
            ) ||
            link.referrer_signup_id ===
              link.recruited_signup_id ||
            byRecruit.has(
              link.recruited_signup_id
            )
          ) {
            throw fail();
          }

          byRecruit.set(
            link.recruited_signup_id,
            link.referrer_signup_id
          );
        }

        if (byRecruit.size) {
          const sponsorIds = [
            ...new Set(
              byRecruit.values()
            ),
          ];

          const sponsors = await read(
            client
              .from("signups")
              .select(
                "id,first_name,last_name,email"
              )
              .in(
                "id",
                sponsorIds
              )
              .limit(201)
          );

          if (
            !Array.isArray(
              sponsors.data
            )
          ) {
            throw fail();
          }

          const byId = new Map(
            sponsors.data.map(
              (sponsor) => [
                sponsor.id,
                sponsor,
              ]
            )
          );

          if (
            byId.size !==
              sponsorIds.length ||
            sponsorIds.some(
              (id) => !byId.has(id)
            )
          ) {
            throw fail();
          }

          members.forEach(
            (member) => {
              const sponsor = byId.get(
                byRecruit.get(member.id)
              );

              if (sponsor) {
                member.referral_email =
                  email(sponsor.email);

                member.referral_name =
                  getFullName(sponsor);

                member.hasSavedReferrer =
                  true;
              }
            }
          );
        }
      }

      // Small batches avoid unbounded concurrent
      // entitlement lookups.
      for (
        let offset = 0;
        offset < members.length;
        offset += 5
      ) {
        await Promise.all(
          members
            .slice(
              offset,
              offset + 5
            )
            .map(
              async (member) => {
                try {
                  const context =
                    await bounded(
                      getEntitlements(
                        member.id
                      )
                    );

                  const entitlement =
                    context?.entitlements;

                  if (
                    context?.member?.id !==
                      member.id ||
                    typeof entitlement
                      ?.canUseBenefits !==
                      "boolean" ||
                    typeof entitlement
                      .isLifetimeFounder !==
                      "boolean"
                  ) {
                    throw fail();
                  }

                  if (
                    entitlement
                      .isLifetimeFounder &&
                    (
                      !/^[A-Z]{2}$/.test(
                        entitlement
                          .founderState
                      ) ||
                      !Number.isInteger(
                        entitlement
                          .founderSeatNumber
                      ) ||
                      entitlement
                        .founderSeatNumber <
                        1 ||
                      entitlement
                        .founderSeatNumber >
                        100
                    )
                  ) {
                    throw fail();
                  }

                  member.verified =
                    entitlement;
                } catch {
                  // Keep unknown.
                  // Never label failed verification
                  // as paid or inactive.
                }
              }
            )
        );
      }

      const mode =
        configResult.data
          .expected_stripe_livemode;

      const financial = {
        environment:
          mode === true
            ? "Production"
            : mode === false
              ? "Test"
              : "Not configured",

        balances: null,
      };

      if (
        typeof mode === "boolean"
      ) {
        const balances =
          Object.fromEntries(
            AWARD_STATUSES.map(
              (status) => [
                status,
                0,
              ]
            )
          );

        const earnings = new Map(
          members.map(
            (member) => [
              member.id,
              0,
            ]
          )
        );

        const seen = new Set();

        let cursor = null;

        let complete = false;

        for (
          let page = 0;
          page < 20;
          page += 1
        ) {
          let queryBuilder =
            client
              .from(
                "clr_reward_awards"
              )
              .select(
                "id,recipient_signup_id,status," +
                  "amount_cents,currency"
              )
              .order("id", {
                ascending: true,
              })
              .limit(1000);

          if (cursor) {
            queryBuilder =
              queryBuilder.gt(
                "id",
                cursor
              );
          }

          const result =
            await read(
              queryBuilder
            );

          if (
            !Array.isArray(
              result.data
            )
          ) {
            throw fail();
          }

          for (
            const award of result.data
          ) {
            if (
              !UUID.test(
                text(award.id)
              ) ||
              !UUID.test(
                text(
                  award
                    .recipient_signup_id
                )
              ) ||
              seen.has(
                award.id
              ) ||
              !AWARD_STATUSES.includes(
                award.status
              ) ||
              award.currency !==
                "usd"
            ) {
              throw fail();
            }

            seen.add(
              award.id
            );

            const amount =
              cents(
                award.amount_cents
              );

            balances[
              award.status
            ] = add(
              balances[
                award.status
              ],
              amount
            );

            if (
              award.status !==
                "reversed" &&
              earnings.has(
                award
                  .recipient_signup_id
              )
            ) {
              earnings.set(
                award
                  .recipient_signup_id,

                add(
                  earnings.get(
                    award
                      .recipient_signup_id
                  ),
                  amount
                )
              );
            }
          }

          if (
            result.data.length <
            1000
          ) {
            complete = true;

            break;
          }

          cursor =
            result.data
              .at(-1)
              .id;
        }

        if (!complete) {
          throw fail(
            "REPORT_LEDGER_LIMIT"
          );
        }

        financial.balances =
          balances;

        members.forEach(
          (member) => {
            member.earningsCents =
              earnings.get(
                member.id
              );
          }
        );
      }

      const summary = {
        registeredAccounts:
          total.count,

        total:
          members.length,

        referred:
          members.filter(
            (member) =>
              member.hasSavedReferrer
          ).length,

        active:
          members.filter(
            (member) =>
              member.verified
                ?.canUseBenefits ===
              true
          ).length,

        inactive:
          members.filter(
            (member) =>
              member.verified
                ?.canUseBenefits ===
              false
          ).length,

        unverified:
          members.filter(
            (member) =>
              !member.verified
          ).length,

        founders:
          members.filter(
            (member) =>
              member.verified
                ?.isLifetimeFounder ===
              true
          ).length,
      };

      const report =
        buildReportEmail({
          members,
          summary,
          range,
          financial,
        });

      let accepted = false;

      if (!dryRun) {
        if (
          Date.now() - started >=
          runBudgetMs
        ) {
          throw fail(
            "REPORT_TIMEOUT"
          );
        }

        const key =
          "cardleo-nightly-v45-" +
          digest(
            `${to}|${from}|${range.dayKey}`
          ).toString("hex");

        let response;

        try {
          response =
            await bounded(
              fetchImpl(
                "https://api.resend.com/emails",
                {
                  method: "POST",

                  redirect: "error",

                  headers: {
                    Authorization:
                      `Bearer ${text(
                        env.RESEND_API_KEY
                      )}`,

                    "Content-Type":
                      "application/json",

                    "Idempotency-Key":
                      key,
                  },

                  body: JSON.stringify({
                    from,
                    to: [to],
                    ...report,
                  }),

                  signal:
                    AbortSignal.timeout(
                      Math.max(
                        1,
                        Math.min(
                          timeoutMs,

                          runBudgetMs -
                            (
                              Date.now() -
                              started
                            )
                        )
                      )
                    ),
                }
              )
            );
        } catch {
          throw fail(
            "EMAIL_DELIVERY_UNCONFIRMED"
          );
        }

        if (!response.ok) {
          throw fail(
            response.status === 409
              ? "EMAIL_RETRY_REQUIRES_REVIEW"
              : "EMAIL_NOT_ACCEPTED"
          );
        }

        const payload =
          await bounded(
            response.json()
          );

        if (
          !text(payload?.id)
        ) {
          throw fail(
            "EMAIL_DELIVERY_UNCONFIRMED"
          );
        }

        accepted = true;
      }

      return respond(200, {
        success: true,

        ok: true,

        dryRun,

        summary,

        financial,

        start:
          range.start.toISOString(),

        end:
          range.end.toISOString(),

        timeZone:
          TIME_ZONE,

        email: {
          provider: "resend",
          accepted,
          delivered: null,
        },

        requiresReview:
          summary.unverified > 0 ||
          financial.balances === null,

        message:
          dryRun
            ? "Report validated; no email sent."
            : "Report accepted by Resend; delivery is not yet confirmed.",
      });
    } catch (error) {
      const safe =
        error instanceof ReportError
          ? error
          : fail();

      return respond(
        safe.status,
        {
          success: false,
          ok: false,
          code: safe.code,
          message: safe.message,
        }
      );
    }
  };
}

export default createNightlyNewMembersHandler();