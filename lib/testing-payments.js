// lib/testing-payments.js

// ============================================================
// CARD LEO REWARDS
// FILE 117 — TESTING PAYMENT SERVICE
// ============================================================
//
// Server-side only.
//
// Uses the isolated financial simulation engine.
//
// ============================================================

import {
  createFinancialSandbox,
  FinancialSandboxError,
} from "./financial-sandbox.js";

import {
  PROGRAM_RULES,
} from "./program-rules.js";

// ============================================================
// CONSTANTS
// ============================================================

const MODEL_ID =
  /^sim_[A-Za-z0-9_-]{1,80}$/;

const MONTHLY_PERIOD =
  /^(20\d{2})-(0[1-9]|1[0-2])$/;

const MAX_COMMANDS = 500;

// ============================================================
// TESTING PAYMENT ERROR
// ============================================================

export class TestingPaymentError extends Error {
  constructor(code, message) {
    super(message);

    this.name =
      "TestingPaymentError";

    this.code = code;

    this.status = 400;
  }
}

// ============================================================
// VALIDATION HELPERS
// ============================================================

function fail(code, message) {
  throw new TestingPaymentError(
    code,
    message
  );
}

function validateId(value) {
  if (
    typeof value !== "string" ||

    !MODEL_ID.test(value)
  ) {
    fail(
      "INVALID_TEST_MEMBER_ID",
      "Provide a valid simulated identifier."
    );
  }

  return value;
}

function validatePeriod(value) {
  if (
    typeof value !== "string" ||

    !MONTHLY_PERIOD.test(value)
  ) {
    fail(
      "INVALID_TEST_PERIOD",
      "Use YYYY-MM format."
    );
  }

  return value;
}

function validateFields(input, allowed) {
  if (
    !input ||

    typeof input !== "object" ||

    Array.isArray(input) ||

    Object.keys(input).some(
      key => !allowed.includes(key)
    )
  ) {
    fail(
      "INVALID_TEST_PAYMENT_INPUT",
      "Provide supported simulation fields."
    );
  }
}

// ============================================================
// CREATE TESTING PAYMENT SERVICE
// ============================================================

export function createTestingPaymentsService({
  startAt,

  policy = {},
} = {}) {
  // ==========================================================
  // CREATE ISOLATED FINANCIAL MODEL
  // ==========================================================

  const model =
    createFinancialSandbox({
      startAt,

      policy,
    });

  // ==========================================================
  // REGISTER TEST MEMBER
  // ==========================================================

  function registerMember(input) {
    return model.registerMember(input);
  }

  // ==========================================================
  // LINK TEST MEMBER REFERRAL
  // ==========================================================

  function linkReferral(input) {
    return model.linkReferral(input);
  }

  // ==========================================================
  // SIMULATE $25 ENROLLMENT PAYMENT
  // ==========================================================

  function simulateEnrollment(input) {
    validateFields(input, [
      "memberId",
      "paymentId",
    ]);

    return model.recordPayment({
      memberId:
        validateId(input.memberId),

      paymentId:
        validateId(input.paymentId),

      kind:
        "enrollment",

      amountCents:
        PROGRAM_RULES.regular.enrollmentCents,

      currency:
        PROGRAM_RULES.currency,

      periods:
        [],
    });
  }

  // ==========================================================
  // SIMULATE $20 MONTHLY PAYMENT
  // ==========================================================

  function simulateMonthlyPayment(input) {
    validateFields(input, [
      "memberId",
      "paymentId",
      "period",
    ]);

    return model.recordPayment({
      memberId:
        validateId(input.memberId),

      paymentId:
        validateId(input.paymentId),

      kind:
        "monthly",

      amountCents:
        PROGRAM_RULES.regular.monthlyCents,

      currency:
        PROGRAM_RULES.currency,

      periods: [
        validatePeriod(input.period),
      ],
    });
  }

  // ==========================================================
  // SIMULATE $1,000 FOUNDER PAYMENT
  // ==========================================================

  function simulateFounderPayment(input) {
    validateFields(input, [
      "memberId",
      "paymentId",
    ]);

    return model.recordPayment({
      memberId:
        validateId(input.memberId),

      paymentId:
        validateId(input.paymentId),

      kind:
        "founder",

      amountCents:
        PROGRAM_RULES.founder.purchaseCents,

      currency:
        PROGRAM_RULES.currency,

      periods:
        [],
    });
  }

  // ==========================================================
  // SIMULATE FAILED MONTHLY PAYMENT
  // ==========================================================

  function simulateFailedPayment(input) {
    validateFields(input, [
      "memberId",
      "period",
    ]);

    return model.recordFailedMonthly({
      memberId:
        validateId(input.memberId),

      period:
        validatePeriod(input.period),
    });
  }

  // ==========================================================
  // SIMULATE MEMBER REACTIVATION
  // ==========================================================

  function simulateReactivation(input) {
    validateFields(input, [
      "memberId",
      "paymentId",
    ]);

    const memberId =
      validateId(input.memberId);

    const member =
      model.getMember(memberId);

    if (
      member.membershipType !== "regular"
    ) {
      fail(
        "FOUNDER_MONTHLY_EXEMPT",
        "Founder memberships have no monthly arrears."
      );
    }

    const missedPeriods =
      member.missedPeriods;

    if (
      !missedPeriods.length
    ) {
      fail(
        "NO_MISSED_PAYMENTS",
        "This simulated member has no missed payments."
      );
    }

    return model.recordPayment({
      memberId,

      paymentId:
        validateId(input.paymentId),

      kind:
        "arrears",

      amountCents:
        missedPeriods.length *
        PROGRAM_RULES.regular.monthlyCents,

      currency:
        PROGRAM_RULES.currency,

      periods:
        missedPeriods,
    });
  }

  // ==========================================================
  // ADVANCE SIMULATED TIME
  // ==========================================================

  function advanceTime(input) {
    validateFields(input, [
      "at",
    ]);

    return model.advanceTo({
      at:
        input.at,
    });
  }

  // ==========================================================
  // GET INDIVIDUAL TEST MEMBER PROFILE
  // ==========================================================

  function getMemberProfile(input) {
    validateFields(input, [
      "memberId",
    ]);

    return model.getMemberProfile({
      memberId:
        validateId(input.memberId),
    });
  }

  // ==========================================================
  // CHECK SIMULATED PAYOUT ELIGIBILITY
  // ==========================================================

  function checkPayout(input) {
    validateFields(input, [
      "awardId",
    ]);

    return model.payoutEligibility({
      awardId:
        input.awardId,
    });
  }

  // ==========================================================
  // SIMULATE PAYOUT
  // ==========================================================

  function simulatePayout(input) {
    validateFields(input, [
      "requestId",
      "awardId",
    ]);

    return model.simulatePayout({
      requestId:
        validateId(input.requestId),

      awardId:
        input.awardId,
    });
  }

  // ==========================================================
  // SIMULATE FOUNDER POOL DISTRIBUTION
  // ==========================================================

  function simulatePoolDistribution(input) {
    return model.simulatePoolDistribution(
      input
    );
  }

  // ==========================================================
  // GET FINANCIAL SNAPSHOT
  // ==========================================================

  function getSnapshot() {
    return model.getSnapshot();
  }

  // ==========================================================
  // SUPPORTED TESTING OPERATIONS
  // ==========================================================

  const operations = Object.freeze({
    register_member:
      registerMember,

    link_referral:
      linkReferral,

    enrollment_payment:
      simulateEnrollment,

    monthly_payment:
      simulateMonthlyPayment,

    founder_payment:
      simulateFounderPayment,

    failed_payment:
      simulateFailedPayment,

    reactivation:
      simulateReactivation,

    advance_clock:
      advanceTime,

    member_profile:
      getMemberProfile,

    payout_check:
      checkPayout,

    payout_simulation:
      simulatePayout,

    pool_close:
      simulatePoolDistribution,
  });

  // ==========================================================
  // EXECUTE INDIVIDUAL TESTING COMMAND
  // ==========================================================

  function executeCommand(command) {
    validateFields(command, [
      "operation",
      "input",
    ]);

    if (
      !Object.hasOwn(
        operations,
        command.operation
      )
    ) {
      fail(
        "UNKNOWN_TEST_COMMAND",
        "The requested testing operation is unsupported."
      );
    }

    return operations[command.operation](
      command.input
    );
  }

  // ==========================================================
  // RETURN PAYMENT SERVICE
  // ==========================================================

  return Object.freeze({
    registerMember,

    linkReferral,

    simulateEnrollment,

    simulateMonthlyPayment,

    simulateFounderPayment,

    simulateFailedPayment,

    simulateReactivation,

    advanceTime,

    getMemberProfile,

    checkPayout,

    simulatePayout,

    simulatePoolDistribution,

    executeCommand,

    getSnapshot,
  });
}

// ============================================================
// REPLAY SAVED SIMULATED PAYMENT SCENARIO
// ============================================================

export function replayTestingPayments(input = {}) {
  validateFields(input, [
    "startAt",
    "policy",
    "commands",
  ]);

  const commands =
    input.commands ?? [];

  if (
    !Array.isArray(commands) ||

    commands.length > MAX_COMMANDS
  ) {
    fail(
      "INVALID_TEST_COMMANDS",
      "Supply at most 500 testing commands."
    );
  }

  const service =
    createTestingPaymentsService({
      startAt:
        input.startAt,

      policy:
        input.policy,
    });

  const results = [];

  for (
    let index = 0;

    index < commands.length;

    index++
  ) {
    const command =
      commands[index];

    try {
      const result =
        service.executeCommand(
          command
        );

      results.push({
        index,

        operation:
          command.operation,

        success:
          true,

        result,
      });
    } catch (error) {
      if (
        !(error instanceof TestingPaymentError) &&

        !(error instanceof FinancialSandboxError)
      ) {
        throw error;
      }

      results.push({
        index,

        operation:
          command?.operation || null,

        success:
          false,

        code:
          error.code,

        message:
          error.message,
      });
    }
  }

  return {
    simulated:
      true,

    productionVerified:
      false,

    providerVerified:
      false,

    databaseVerified:
      false,

    success:
      results.every(
        result => result.success
      ),

    results,

    snapshot:
      service.getSnapshot(),
  };
}

export default createTestingPaymentsService;