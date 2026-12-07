// api/admin/testing-payouts.js

// ============================================================
// CARD LEO REWARDS
// FILE 122 — ADMIN TESTING PAYOUT API
// ============================================================
//
// GET  /api/admin/testing-payouts?scenarioId=...
//
// GET  /api/admin/testing-payouts?scenarioId=...&memberId=...
//
// POST /api/admin/testing-payouts
//
// Supported actions:
// - payout_check
// - payout_simulation
// - pool_close
// - advance_clock
//
// Requires:
// File 120 — api/admin/testing-payments.js
//
// All payouts and distributions are simulated.
//
// ============================================================

import {
  createTestingPaymentsHandler,
} from "./testing-payments.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

// ============================================================
// SUPPORTED PAYOUT ACTIONS
// ============================================================

const PAYOUT_ACTIONS = Object.freeze([
  "payout_check",

  "payout_simulation",

  "pool_close",

  "advance_clock",
]);

// ============================================================
// FORMAT SIMULATED PAYOUT RESPONSE
// ============================================================

function payoutResponse(payload) {
  // Preserve existing errors.

  if (payload.success !== true) {
    return payload;
  }

  const snapshot =
    payload.snapshot;

  // ==========================================================
  // VERIFY SIMULATED FINANCIAL RESULTS
  // ==========================================================

  if (
    payload.simulated !== true ||

    snapshot?.scope !==
      "isolated_financial_model" ||

    !Array.isArray(snapshot.awards)
  ) {
    throw new Error(
      "Invalid simulated payout response"
    );
  }

  // ==========================================================
  // DETERMINE INDIVIDUAL OR SCENARIO REWARDS
  // ==========================================================

  const profile =
    payload.profile;

  const awards =
    profile

      ? profile.awards

      : snapshot.awards;

  // ==========================================================
  // PAYOUT TOTALS
  // ==========================================================

  const totals = {
    heldCents:
      0,

    availableCents:
      0,

    paidCents:
      0,

    totalCents:
      0,
  };

  // ==========================================================
  // CALCULATE SIMULATED REWARD BALANCES
  // ==========================================================

  for (const award of awards) {
    // Verify monetary amount.

    if (
      !Number.isSafeInteger(
        award.amountCents
      ) ||

      award.amountCents < 0
    ) {
      throw new Error(
        "Invalid award amount"
      );
    }

    // ========================================================
    // DETERMINE PAYOUT CATEGORY
    // ========================================================

    const bucket =
      award.status === "paid"

        ? "paidCents"

        : award.eligibility?.eligible === true

          ? "availableCents"

          : "heldCents";

    totals[bucket] +=
      award.amountCents;

    totals.totalCents +=
      award.amountCents;
  }

  // ==========================================================
  // RETURN COMPLETE PAYOUT SIMULATION
  // ==========================================================

  return {
    ...payload,

    // ========================================================
    // MEMBER PAYOUT INFORMATION
    // ========================================================

    payouts: {
      awards,

      totals,

      minimumHoldDays:
        PROGRAM_RULES.payout.minimumHoldDays,

      minimumQualifyingPersonalRecruits:
        PROGRAM_RULES.payout
          .minimumQualifyingPersonalRecruits,

      simulated:
        true,
    },

    // ========================================================
    // FOUNDER GROWTH POOL INFORMATION
    // ========================================================

    pool: {
      contributedCents:
        snapshot.totals.poolContributedCents,

      awardedCents:
        snapshot.totals.poolAwardedCents,

      uncommittedCents:
        snapshot.totals.poolUncommittedCents,

      policyAssumptions:
        snapshot.policyAssumptions,

      simulated:
        true,
    },

    // ========================================================
    // VERIFICATION STATUS
    // ========================================================

    productionVerified:
      false,

    providerVerified:
      false,

    databaseVerified:
      false,
  };
}

// ============================================================
// CREATE ADMIN TESTING PAYOUT HANDLER
// ============================================================

export function createTestingPayoutsHandler({
  paymentsHandler,

  ...options
} = {}) {

  // ==========================================================
  // REUSE FILE 120 PAYMENT ENGINE
  // ==========================================================

  const handlePayments =
    paymentsHandler ||

    createTestingPaymentsHandler({
      ...options,

      allowedActions:
        PAYOUT_ACTIONS,
    });

  return async function handler(
    req,
    res
  ) {

    // ========================================================
    // RESPONSE ADAPTER
    // ========================================================
    //
    // File 120 handles:
    //
    // - Administrator authorization
    // - Staging database protection
    // - Scenario ownership
    // - Request validation
    // - Persistent event history
    // - Duplicate command protection
    // - Payout eligibility calculations
    //
    // ========================================================

    const adapter = {
      statusCode:
        200,

      get headersSent() {
        return res.headersSent;
      },

      // ======================================================
      // PRESERVE RESPONSE HEADERS
      // ======================================================

      setHeader(name, value) {
        return res.setHeader(
          name,
          value
        );
      },

      // ======================================================
      // PROCESS SIMULATED PAYOUT RESPONSE
      // ======================================================

      end(value) {
        let output;

        try {
          // Read verified simulation results.

          const payload =
            JSON.parse(value);

          output =
            payoutResponse(
              payload
            );

          res.statusCode =
            this.statusCode;

        } catch {
          // ==================================================
          // SAFE PAYOUT ERROR RESPONSE
          // ==================================================

          res.statusCode = 503;

          output = {
            success:
              false,

            ok:
              false,

            code:
              "TESTING_PAYOUT_UNAVAILABLE",

            message:
              "Unable to confirm simulated payout results. Retry with the same request identifier.",
          };
        }

        // ====================================================
        // SEND FINAL RESPONSE
        // ====================================================

        return res.end(
          JSON.stringify(output)
        );
      },
    };

    // ========================================================
    // EXECUTE AUTHORIZED PAYOUT TEST
    // ========================================================

    return handlePayments(
      req,
      adapter
    );
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createTestingPayoutsHandler();