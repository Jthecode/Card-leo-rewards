// api/admin/testing-memberships.js

// ============================================================
// CARD LEO REWARDS
// FILE 121 — ADMIN TESTING MEMBERSHIP API
// ============================================================
//
// GET  /api/admin/testing-memberships?scenarioId=...
// GET  /api/admin/testing-memberships?scenarioId=...&memberId=...
// POST /api/admin/testing-memberships
//
// Includes:
// - Regular membership activation
// - Lifetime founder membership
// - Simulated payment verification
// - Active, pending and suspended membership statuses
// - Failed monthly payments
// - Reactivation
// - Outstanding membership balances
// - Benefits eligibility
// - Recruiting eligibility
// - Membership statistics
//
// Requires:
// File 120 — api/admin/testing-payments.js
//
// ============================================================

import {
  createTestingPaymentsHandler,
} from "./testing-payments.js";

// ============================================================
// CONSTANTS
// ============================================================

const MODEL_ID =
  /^sim_([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

// ============================================================
// CONVERT MODEL ID TO TEST ACCOUNT ID
// ============================================================

function signupId(value) {
  const match =
    typeof value === "string" &&
    MODEL_ID.exec(value);

  if (!match) {
    throw new Error(
      "Invalid simulated member identifier"
    );
  }

  return match[1].toLowerCase();
}

// ============================================================
// MAP SIMULATED MEMBERSHIP
// ============================================================

export function mapTestingMembership(member) {
  // ==========================================================
  // TEST MEMBER IDENTIFIER
  // ==========================================================

  const id = signupId(
    member.id
  );

  // ==========================================================
  // MEMBERSHIP TYPE
  // ==========================================================

  const founder =
    member.membershipType === "founder";

  // ==========================================================
  // MEMBERSHIP ACTIVATION
  // ==========================================================

  const active =
    member.benefitsActive === true;

  // ==========================================================
  // MEMBERSHIP PAYMENT PERIODS
  // ==========================================================

  const missedPeriods = [
    ...member.missedPeriods,
  ];

  const paidPeriods = [
    ...member.paidPeriods,
  ];

  // ==========================================================
  // DETERMINE MEMBERSHIP STATUS
  // ==========================================================
  //
  // Active:
  //   Qualifying simulated membership payment.
  //
  // Suspended:
  //   Outstanding missed membership payments.
  //
  // Pending:
  //   Membership has not been activated.
  //
  // ==========================================================

  const status = active

    ? "active"

    : missedPeriods.length

      ? "suspended"

      : "pending";

  // ==========================================================
  // RETURN SIMULATED MEMBERSHIP INFORMATION
  // ==========================================================

  return {
    memberId:
      id,

    modelMemberId:
      member.id,

    membershipType:
      member.membershipType,

    membershipStatus:
      status,

    state:
      member.state,

    referrerId:
      member.referrerId

        ? signupId(
            member.referrerId
          )

        : null,

    founderSeat:
      member.founderSeat,

    lifetimeFounder:
      founder &&
      member.lifetimeFounder === true,

    // ========================================================
    // BENEFITS ACCESS
    // ========================================================

    benefitsActive:
      active,

    // ========================================================
    // REFERRAL ACCESS
    // ========================================================

    recruitingAllowed:
      member.recruitingAllowed === true,

    // ========================================================
    // PAYMENT HISTORY
    // ========================================================

    paidPeriods,

    missedPeriods,

    missedMonths:
      missedPeriods.length,

    // Outstanding balance is expressed in USD cents.

    arrearsCents:
      member.arrearsCents,

    // ========================================================
    // QUALIFYING PERSONAL RECRUITS
    // ========================================================

    qualifyingPersonalRecruits:
      member.qualifyingPersonalRecruits,

    // ========================================================
    // MEMBERSHIP CHARGES
    // ========================================================

    charges:
      member.charges,

    simulated:
      true,
  };
}

// ============================================================
// FORMAT MEMBERSHIP API RESPONSE
// ============================================================

function membershipResponse(payload) {
  // Preserve authorization, configuration and payment errors.

  if (payload.success !== true) {
    return payload;
  }

  // ==========================================================
  // VERIFY SIMULATED FINANCIAL RESULTS
  // ==========================================================

  if (
    payload.simulated !== true ||

    payload.snapshot?.scope !==
      "isolated_financial_model" ||

    !Array.isArray(
      payload.snapshot.members
    )
  ) {
    throw new Error(
      "Invalid simulation result"
    );
  }

  // ==========================================================
  // MAP TESTING MEMBERS
  // ==========================================================

  const memberships =
    payload.snapshot.members.map(
      mapTestingMembership
    );

  // ==========================================================
  // MEMBERSHIP STATISTICS
  // ==========================================================

  const totals = {
    members:
      memberships.length,

    active:
      0,

    pending:
      0,

    suspended:
      0,

    lifetimeFounders:
      0,
  };

  // ==========================================================
  // CALCULATE MEMBERSHIP TOTALS
  // ==========================================================

  for (const member of memberships) {
    totals[member.membershipStatus]++;

    if (member.lifetimeFounder) {
      totals.lifetimeFounders++;
    }
  }

  // ==========================================================
  // FIND REQUESTED MEMBERSHIP
  // ==========================================================

  const selectedId =
    payload.profile?.member?.id ||

    payload.result?.memberId ||

    payload.result?.id;

  const membership = selectedId

    ? memberships.find(
        (item) =>
          item.modelMemberId === selectedId
      ) || null

    : null;

  // ==========================================================
  // COMPLETE MEMBERSHIP RESPONSE
  // ==========================================================

  return {
    ...payload,

    memberships,

    membership,

    membershipTotals:
      totals,

    simulatedAt:
      payload.snapshot.now,

    productionVerified:
      false,

    providerVerified:
      false,

    databaseVerified:
      false,
  };
}

// ============================================================
// CREATE ADMIN TESTING MEMBERSHIPS HANDLER
// ============================================================

export function createTestingMembershipsHandler({
  paymentsHandler,

  ...paymentOptions
} = {}) {

  // ==========================================================
  // REUSE FILE 120 PAYMENT SERVICE
  // ==========================================================

  const handlePayments =
    paymentsHandler ||

    createTestingPaymentsHandler(
      paymentOptions
    );

  return async function handler(
    req,
    res
  ) {
    // ========================================================
    // MEMBERSHIP RESPONSE ADAPTER
    // ========================================================
    //
    // File 120 handles:
    //
    // - Administrator authentication
    // - Staging environment verification
    // - Scenario ownership
    // - Request validation
    // - Rate limiting
    // - Simulated payment processing
    // - Persistent payment history
    //
    // This API adds membership status information to
    // the verified financial simulation response.
    //
    // ========================================================

    const adapter = {
      statusCode:
        200,

      get headersSent() {
        return res.headersSent;
      },

      // ======================================================
      // RESPONSE HEADERS
      // ======================================================

      setHeader(name, value) {
        return res.setHeader(
          name,
          value
        );
      },

      // ======================================================
      // COMPLETE API RESPONSE
      // ======================================================

      end(value) {
        let output;

        try {
          // ==================================================
          // READ VERIFIED PAYMENT RESPONSE
          // ==================================================

          const payload =
            JSON.parse(value);

          // ==================================================
          // MAP MEMBERSHIP INFORMATION
          // ==================================================

          output =
            membershipResponse(
              payload
            );

          res.statusCode =
            this.statusCode;

        } catch {
          // ==================================================
          // SAFE MEMBERSHIP ERROR
          // ==================================================

          res.statusCode = 503;

          output = {
            success:
              false,

            ok:
              false,

            code:
              "TESTING_MEMBERSHIP_UNAVAILABLE",

            message:
              "Unable to confirm simulated membership status. Retry with the same request identifier.",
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
    // PROCESS AUTHORIZED TESTING REQUEST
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

export default createTestingMembershipsHandler();