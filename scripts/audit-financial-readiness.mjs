/**
 * File 62 — scripts/audit-financial-readiness.mjs
 * Static source inventory only: never imports application modules or providers.
 * node scripts/audit-financial-readiness.mjs           -> JSON; exit 1 (unverified)
 * node scripts/audit-financial-readiness.mjs --write   -> generate File 63; exit 0
 * node scripts/audit-financial-readiness.mjs --check   -> compare File 63; exit 0/1
 * Generation/freshness success is NOT financial readiness or integration proof.
 */
import {
  readFile,
  writeFile,
  rename,
  unlink,
  realpath,
  stat,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const SNAPSHOT = "lib/financial-source-review.js";
const MAX_BYTES = 2 * 1024 * 1024;

export const AUDIT_VERSION = 2;

export const FINANCIAL_SOURCE_FILES = Object.freeze([
  "scripts/audit-financial-readiness.mjs",
  "lib/program-rules.js",
  "lib/admin-auth.js",
  "lib/member-entitlements.js",
  "lib/founders.js",
  "lib/payment-ledger.js",
  "lib/referral-bonuses.js",
  "lib/payouts.js",
  "lib/rewards.js",
  "lib/allowance-rewards.js",
  "lib/growth-pool.js",
  "lib/referrals.js",
  "api/founders/availability.js",
  "api/founders/create-checkout-session.js",
  "api/billing/create-checkout-session.js",
  "api/billing/webhook.js",
  "api/stripe/webhook.js",
  "api/billing/reactivate.js",
  "api/cards/fund-allowance.js",
  "api/cron/process-payouts.js",
  "api/cron/nightly-new-members-email.js",
  "api/admin/founders.js",
  "api/admin/payouts.js",
  "lib/financial-sandbox.js",
  "api/admin/financial-test-runs.js",
  "lib/financial-test-scenarios.js",
  "supabase/migrations/007_financial_founders.sql",
  "supabase/migrations/008_financial_procedures.sql",
  "package.json",
  "vercel.json",
]);

const OPTIONAL_FILES = new Set([
  "api/stripe/webhook.js",
]);

const hash = value =>
  createHash("sha256").update(value).digest("hex");

const inside = (base, file) => {
  const relative = path.relative(base, file);

  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

async function loadSource(base, file) {
  try {
    const target = await realpath(path.join(base, file));

    if (!inside(base, target)) {
      return {
        path: file,
        state: "OUTSIDE_ROOT",
        sha256: null,
      };
    }

    const info = await stat(target);

    if (!info.isFile() || info.size > MAX_BYTES) {
      return {
        path: file,
        state: "INVALID_FILE",
        sha256: null,
      };
    }

    const buffer = await readFile(target);

    if (buffer.length > MAX_BYTES) {
      return {
        path: file,
        state: "INVALID_FILE",
        sha256: null,
      };
    }

    return {
      path: file,
      state: "READ",
      sha256: hash(buffer),
      text: buffer.toString("utf8"),
    };
  } catch (error) {
    return {
      path: file,
      state:
        error?.code === "ENOENT"
          ? "MISSING"
          : "UNREADABLE",
      sha256: null,
    };
  }
}

/**
 * Reads a fixed allowlist.
 * base is a local repository root, not a URL.
 */
export async function auditFinancialSource(base = root) {
  const canonicalBase = await realpath(path.resolve(base));

  const loaded = await Promise.all(
    FINANCIAL_SOURCE_FILES.map(file =>
      loadSource(canonicalBase, file)
    )
  );

  const sources = new Map(
    loaded.map(item => [
      item.path,
      item.text || "",
    ])
  );

  const inventory = loaded.map(({ text, ...item }) => ({
    ...item,
    required: !OPTIONAL_FILES.has(item.path),
  }));

  const sourceFingerprint = hash(
    JSON.stringify({
      auditVersion: AUDIT_VERSION,
      inventory,
    })
  );

  const checks = [];

  const add = (
    id,
    title,
    status,
    evidence,
    action
  ) => {
    checks.push({
      id,
      title,
      status,
      evidence,
      action,
      scope: "source_review",
    });
  };

  // Tokens are text-search hints, including possible comments/dead code.
  // A located token never establishes executable wiring or a passing test.
  function locate(id, title, requirements, action) {
    const absent = requirements.filter(
      ([file, token]) =>
        !sources.get(file)?.includes(token)
    );

    add(
      id,
      title,
      absent.length ? "BLOCKED" : "NOT_VERIFIED",
      absent.length
        ? `Expected source text not located: ${absent
            .map(
              ([file, token]) =>
                `${file} (${token})`
            )
            .join("; ")}.`
        : `Expected text located in: ${[
            ...new Set(
              requirements.map(([file]) => file)
            ),
          ].join(
            ", "
          )}. Text search is not execution evidence.`,
      action
    );
  }

  const missing = inventory.filter(
    item =>
      item.required &&
      item.state !== "READ"
  );

  add(
    "source-inventory",
    "Required source files readable",
    missing.length ? "BLOCKED" : "NOT_VERIFIED",
    missing.length
      ? `Unavailable: ${missing
          .map(
            item =>
              `${item.path}: ${item.state}`
          )
          .join("; ")}.`
      : `${
          inventory.filter(
            item => item.state === "READ"
          ).length
        } allowlisted files read and hashed; syntax and runtime behavior not verified.`,
    "Resolve unavailable files, then run syntax checks and the relevant tests."
  );

  locate(
    "checkout-prices",
    "$25 enrollment and $20 monthly checkout",
    [
      [
        "api/billing/create-checkout-session.js",
        "CARDLEO_ACTIVATION_PRICE_ID",
      ],
      [
        "api/billing/create-checkout-session.js",
        "CARDLEO_MONTHLY_PRICE_ID",
      ],
    ],
    "Verify actual test-mode USD price amounts and recurrence; complete regular checkout and inspect verified ledger records."
  );

  locate(
    "billing-day",
    "Monthly billing on the 10th",
    [
      [
        "api/billing/create-checkout-session.js",
        "getNextBillingDayUnixTimestamp",
      ],
      [
        "lib/program-rules.js",
        "monthlyBillingDay: 10",
      ],
    ],
    "Confirm billing timezone and first-charge policy; advance a Stripe test clock across the billing boundary."
  );

  locate(
    "commissions-wired",
    "$7 direct and $1 second-level on paid $20 periods",
    [
      [
        "api/billing/webhook.js",
        "ledger.recordPaidInvoice",
      ],
      [
        "lib/payment-ledger.js",
        "clr_post_membership_payment",
      ],
      [
        "supabase/migrations/008_financial_procedures.sql",
        "public.clr_post_membership_payment",
      ],
    ],
    "Verify signed test webhooks through the deployed route and database; replay invoices and inspect both sponsor awards. Enrollment and founder purchases must not commission."
  );

  locate(
    "recurring-pool",
    "$2 pool contribution per paid $20 period",
    [
      [
        "lib/growth-pool.js",
        "PROGRAM_RULES.pool.contributionCentsPerMonthlyPayment",
      ],
      [
        "supabase/migrations/007_financial_founders.sql",
        "clr_monthly_allocations",
      ],
      [
        "supabase/migrations/008_financial_procedures.sql",
        "clr_post_membership_payment",
      ],
    ],
    "Check first payment, renewals and multi-month arrears in an isolated database. Each paid monthly period contributes exactly 200 cents once."
  );

  locate(
    "pool-cadence",
    "One pool with three-month periods",
    [
      [
        "lib/program-rules.js",
        "numberOfPools: 1",
      ],
      [
        "lib/program-rules.js",
        "payoutIntervalMonths: 3",
      ],
      [
        "supabase/migrations/008_financial_procedures.sql",
        "interval '3 months'",
      ],
      [
        "lib/growth-pool.js",
        "clr_close_pool_period",
      ],
    ],
    "Confirm the initial period, timezone and cross-state policy; test boundaries, equal shares, cent remainders and duplicate closing."
  );

  locate(
    "bonus",
    "Repeating $100 personal-recruit milestones",
    [
      [
        "lib/referral-bonuses.js",
        "clr_award_recruitment_bonuses",
      ],
      [
        "supabase/migrations/007_financial_founders.sql",
        "clr_bonus_milestone_once_uidx",
      ],
    ],
    "Approve qualification policy; verify 9/10/20/30 distinct recruits, renewals, concurrent events and reversals against database awards."
  );

  locate(
    "founders",
    "$1,000 lifetime membership and 100-per-state cap",
    [
      [
        "lib/founders.js",
        "clr_reserve_founder",
      ],
      [
        "lib/founders.js",
        "clr_confirm_founder_payment",
      ],
      [
        "supabase/migrations/007_financial_founders.sql",
        "clr_founder_occupied_seat_uidx",
      ],
      [
        "api/founders/create-checkout-session.js",
        "createFounderCheckoutHandler",
      ],
      [
        "lib/program-rules.js",
        "monthlyCents: 0",
      ],
    ],
    "Validate the one-time founder price; race concurrent attempts for the last seat. Verify paid founder benefits, permanent state, recruiting and absence of regular fees/subscriptions."
  );

  locate(
    "founder-pool",
    "Founder pool closing path",
    [
      [
        "supabase/migrations/008_financial_procedures.sql",
        "public.clr_close_pool_period",
      ],
      [
        "supabase/migrations/008_financial_procedures.sql",
        "CLR_POOL_CONFIGURATION_REQUIRED",
      ],
      [
        "supabase/migrations/007_financial_founders.sql",
        "clr_pool_member_period_once_uidx",
      ],
    ],
    "Resolve and approve the state allocation formula before enabling distributions; test recipient eligibility and award uniqueness in the database."
  );

  locate(
    "payout-gates",
    "Hold, qualification, claim and settlement paths",
    [
      [
        "lib/payouts.js",
        "PROGRAM_RULES.payout.minimumHoldDays",
      ],
      [
        "lib/payouts.js",
        "clr_claim_payout_item",
      ],
      [
        "lib/payouts.js",
        "clr_complete_payout_item",
      ],
      [
        "api/cards/fund-allowance.js",
        "SETTLED",
      ],
    ],
    "Test day 29/day 30, three/four qualifying recruits, concurrent claims, provider timeouts and independently retrieved settlement proof."
  );

  locate(
    "reactivation",
    "Missed payments preserve team and require arrears recovery",
    [
      [
        "api/billing/reactivate.js",
        "create",
      ],
      [
        "lib/program-rules.js",
        "preserveReferralRelationships: true",
      ],
      [
        "lib/program-rules.js",
        "arrearsCentsPerMissedMonth: 2000",
      ],
    ],
    "Fail two real test invoices; verify benefits suspend and team links remain. Pay the $40 arrears and verify webhook-driven reactivation without another enrollment fee."
  );

  locate(
    "reversals",
    "Refund and dispute review paths",
    [
      [
        "api/billing/webhook.js",
        "ledger.recordChargeRefund",
      ],
      [
        "api/billing/webhook.js",
        "ledger.recordDispute",
      ],
      [
        "lib/payouts.js",
        "clr_record_payment_reversal",
      ],
    ],
    "Replay duplicate/out-of-order events, partial/full refunds and disputes. Reconcile awards, reserved payouts, settled liabilities and review holds."
  );

  locate(
    "disabled-defaults",
    "Financial processing and payouts default disabled",
    [
      [
        "supabase/migrations/007_financial_founders.sql",
        "financial_processing_enabled boolean not null default false",
      ],
      [
        "supabase/migrations/007_financial_founders.sql",
        "payouts_enabled boolean not null default false",
      ],
    ],
    "Inspect deployed configuration and policies separately; migration defaults do not establish current database values."
  );

  locate(
    "isolated-tester",
    "Protected model-run endpoint and local scenarios",
    [
      [
        "api/admin/financial-test-runs.js",
        "CARDLEO_FINANCIAL_TESTER_ENABLED",
      ],
      [
        "api/admin/financial-test-runs.js",
        "authenticateAdmin",
      ],
      [
        "lib/financial-sandbox.js",
        "isolated_financial_model",
      ],
      [
        "lib/financial-test-scenarios.js",
        "runFinancialScenarios",
      ],
    ],
    "Run the local suite and authenticated model endpoint. Their results do not verify providers, deployed database constraints or production readiness."
  );

  const legacy = inventory.find(
    item =>
      item.path === "api/stripe/webhook.js"
  );

  add(
    "webhook-routing",
    "Legacy webhook route requires explicit review",
    legacy.state === "MISSING"
      ? "NOT_VERIFIED"
      : "BLOCKED",
    legacy.state === "MISSING"
      ? "No api/stripe/webhook.js file was found in this inventory; deployed Stripe destinations remain unknown."
      : "A second webhook path is present or unreadable. This audit cannot establish whether it delegates safely or receives live events.",
    "Review File 20 and Stripe endpoint configuration. Establish one canonical processing path; test duplicate delivery across every enabled endpoint."
  );

  add(
    "owner-policy",
    "Live financial policies require explicit approval",
    "BLOCKED",
    "Source text and model assumptions do not establish approved cross-state allocation, recruit qualification, hold start, missing-sponsor handling or payout dates.",
    "Record the owner-approved decisions and verify deployed configuration before enabling affected money movements."
  );

  let cronJobs = [];
  let configValid = false;

  try {
    const parsed = JSON.parse(
      sources.get("vercel.json")
    );

    cronJobs = parsed?.crons ?? [];

    configValid =
      !!parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Array.isArray(cronJobs) &&
      cronJobs.every(
        job =>
          job &&
          typeof job.path === "string" &&
          /^\/api\/[a-zA-Z0-9/_-]+$/.test(
            job.path
          ) &&
          typeof job.schedule === "string" &&
          job.schedule
            .trim()
            .split(/\s+/).length === 5
      );
  } catch {
    configValid = false;
  }

  const payoutScheduled =
    configValid &&
    cronJobs.some(
      job =>
        job.path ===
        "/api/cron/process-payouts"
    );

  add(
    "schedules",
    "Payout worker schedule declared in Vercel",
    payoutScheduled
      ? "NOT_VERIFIED"
      : "BLOCKED",
    !configValid
      ? "Vercel cron configuration could not be read as the expected structure."
      : payoutScheduled
        ? "Payout worker path is declared. Cron expression semantics, deployment and execution are not verified."
        : "No /api/cron/process-payouts entry is declared. External scheduler configuration is not observable here.",
    "Complete File 73; confirm scheduler timezone, authentication, retries and settlement reconciliation. The worker does not automatically approve batches or close pool periods."
  );

  const counts = {
    BLOCKED: 0,
    NOT_VERIFIED: 0,
  };

  for (const check of checks) {
    counts[check.status]++;
  }

  return {
    auditVersion: AUDIT_VERSION,
    sourceFingerprint,
    scope: "source_review_snapshot",
    ready: false,
    productionVerified: false,
    providerVerified: false,
    databaseVerified: false,
    testsExecuted: false,
    realPaymentsExecuted: false,
    inventory,
    checks,
    summary: {
      total: checks.length,
      ...counts,
    },
    limitations: [
      "Only allowlisted local files are read. This is not a whole-repository or security audit.",
      "Text matches may occur in comments, strings or unreachable code; imports, syntax and behavior are not validated.",
      "No application module, model scenario, test suite, SQL migration, provider request or financial operation is executed.",
      "No deployed environment variable, database policy, Stripe destination, scheduler or settlement is observed.",
      "A fingerprint identifies these source bytes; it is not a deployment identity or approval.",
    ],
    note: "Static review only. NOT_VERIFIED means source text was located or manual verification remains. BLOCKED means missing evidence or an unresolved review item. Neither means a passing integration test.",
  };
}

export function serializeFinancialSourceReview(
  report
) {
  return (
    "// Generated by node scripts/audit-financial-readiness.mjs --write. Static evidence only.\n" +
    "export default " +
    JSON.stringify(report, null, 2) +
    ";\n"
  );
}

async function main(args) {
  if (
    args.some(
      arg =>
        !["--write", "--check"].includes(arg)
    ) ||
    new Set(args).size !== args.length ||
    args.length > 1
  ) {
    console.error(
      "Use no flag, --write, or --check. Generation/freshness is not readiness."
    );

    process.exitCode = 2;
    return;
  }

  try {
    const report =
      await auditFinancialSource();

    const serialized =
      serializeFinancialSourceReview(report);

    const destination = path.join(
      root,
      SNAPSHOT
    );

    if (args.includes("--write")) {
      const temporary =
        `${destination}.${randomUUID()}.tmp`;

      try {
        await writeFile(
          temporary,
          serialized,
          {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
          }
        );

        await rename(
          temporary,
          destination
        );
      } finally {
        await unlink(temporary).catch(
          () => {}
        );
      }

      console.log(
        JSON.stringify(
          {
            snapshotWritten: true,
            ...report,
          },
          null,
          2
        )
      );

      return;
    }

    if (args.includes("--check")) {
      const current = await readFile(
        destination,
        "utf8"
      ).catch(() => null);

      const snapshotCurrent =
        current === serialized;

      console.log(
        JSON.stringify(
          {
            snapshotCurrent,
            ...report,
          },
          null,
          2
        )
      );

      process.exitCode =
        snapshotCurrent ? 0 : 1;

      return;
    }

    console.log(
      JSON.stringify(report, null, 2)
    );

    // Static evidence alone cannot establish readiness.
    process.exitCode = 1;
  } catch {
    console.error(
      "Financial source audit failed. No financial operation was executed."
    );

    process.exitCode = 2;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    fileURLToPath(import.meta.url)
) {
  await main(process.argv.slice(2));
}