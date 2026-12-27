// lib/testing-payments.js

// ============================================================
// CARD LEO REWARDS
// TESTING PAYMENT SERVICE
// ============================================================
//
// Server-side financial simulation only.
//
// Regular membership:
// $25 activation
// $20 first month
// $45 total initial payment
// $20 recurring monthly
//
// Founder membership:
// $1,000 lifetime
// No monthly membership charges
//
// No real Stripe charges.
// No production database writes.
// No real payout execution.
//
// ============================================================

import {
  createFinancialSandbox,
  FinancialSandboxError
} from "./financial-sandbox.js";

import {
  PROGRAM_RULES,
  getFirstRegularRenewalDateString
} from "./program-rules.js";

// ============================================================
// PROGRAM RULES
// ============================================================

const {
  regular,
  founder,
  currency
} = PROGRAM_RULES;

// Reserved for internal first-month payment entries.

const internal = "sim_initial_line_";

// ============================================================
// TESTING PAYMENT ERROR
// ============================================================

export class TestingPaymentError extends Error {

  constructor(code, message) {

    super(message);

    this.name = "TestingPaymentError";

    this.code = code;

    this.status = 400;

  }

}

// ============================================================
// ERROR HANDLER
// ============================================================

function fail(code, message) {

  throw new TestingPaymentError(
    code,
    message
  );

}

// ============================================================
// VALIDATE SUPPORTED INPUT FIELDS
// ============================================================

function fields(input, ...allowed) {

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
// VALIDATE SIMULATED IDENTIFIERS
// ============================================================

function id(value) {

  if (

    typeof value !== "string" ||

    !/^sim_[A-Za-z0-9_-]{1,80}$/.test(value)

  ) {

    fail(
      "INVALID_TEST_MEMBER_ID",
      "Provide a valid simulated identifier."
    );

  }

  return value;

}

// ============================================================
// VALIDATE MEMBERSHIP PERIOD
//
// YYYY-MM
// ============================================================

function period(value) {

  if (

    typeof value !== "string" ||

    !/^20\d{2}-(0[1-9]|1[0-2])$/.test(value)

  ) {

    fail(
      "INVALID_TEST_PERIOD",
      "Use YYYY-MM format."
    );

  }

  return value;

}

// ============================================================
// VALIDATE PAYMENT INFORMATION
// ============================================================

function payment(
  input,
  withPeriod = false
) {

  fields(

    input,

    "memberId",

    "paymentId",

    ...(withPeriod
      ? ["period"]
      : [])

  );

  const paymentId =
    id(input.paymentId);

  if (paymentId.startsWith(internal)) {

    fail(
      "RESERVED_PAYMENT_ID",
      "Choose a different simulated payment ID."
    );

  }

  return {

    memberId: id(input.memberId),

    paymentId,

    currency

  };

}

// ============================================================
// CREATE TESTING PAYMENT SERVICE
// ============================================================

export function createTestingPaymentsService({

  startAt,

  policy = {}

} = {}) {

  const options = structuredClone({

    startAt,

    policy

  });

  let model =
    createFinancialSandbox(options);

  // Successful operations are retained for rollback.

  const history = [];

  // Combined initial membership payment receipts.

  const initial = new Map();

  // ==========================================================
  // RECORD A SUCCESSFUL SANDBOX OPERATION
  // ==========================================================

  function write(method, input) {

    const saved =
      structuredClone(input);

    const result =
      model[method](input);

    history.push([
      method,
      saved
    ]);

    return result;

  }

  // ==========================================================
  // INITIAL REGULAR MEMBERSHIP PAYMENT
  //
  // $25 activation
  // $20 first month
  // $45 total
  //
  // Only the $20 membership component participates in
  // monthly referral and Founder pool allocations.
  // ==========================================================

  function simulateEnrollment(input) {

    const base =
      payment(input, true);

    const {

      memberId,

      paymentId

    } = base;

    // ========================================================
    // DUPLICATE INITIAL PAYMENT PROTECTION
    // ========================================================

    const previous =
      initial.get(paymentId);

    if (previous) {

      if (

        previous.memberId !== memberId ||

        (

          input.period !== undefined &&

          period(input.period) !==
            previous.periods[0]

        )

      ) {

        fail(
          "PAYMENT_REPLAY_CONFLICT",
          "Payment ID already used for another signup."
        );

      }

      return {

        ...structuredClone(previous),

        duplicate: true

      };

    }

    // ========================================================
    // GET SIMULATED PAYMENT TIME
    // ========================================================

    const paidAt =
      model.getSnapshot().now;

    // ========================================================
    // CALCULATE NEXT BILLING DATE
    //
    // The shared rules determine the signup calendar month
    // using Eastern time.
    // ========================================================

    const nextBillingDate =
      getFirstRegularRenewalDateString(
        new Date(paidAt)
      );

    // ========================================================
    // DETERMINE FIRST PAID MEMBERSHIP MONTH
    // ========================================================

    const date = new Date(
      nextBillingDate + "T12:00:00Z"
    );

    date.setUTCMonth(
      date.getUTCMonth() - 1
    );

    const first = period(

      date
        .toISOString()
        .slice(0, 7)

    );

    if (

      input.period !== undefined &&

      period(input.period) !== first

    ) {

      fail(
        "INVALID_INITIAL_PERIOD",
        "First month must match the simulated signup month."
      );

    }

    // ========================================================
    // VERIFY MEMBERSHIP PRICING
    // ========================================================

    const activationCents =
      regular.enrollmentCents;

    const firstMonthCents =
      regular.monthlyCents;

    const amountCents =
      activationCents + firstMonthCents;

    if (

      currency !== "usd" ||

      activationCents !== 2500 ||

      firstMonthCents !== 2000 ||

      regular.initialChargeCents !==
        amountCents ||

      regular.monthlyBillingDay !== 10

    ) {

      fail(
        "INVALID_TEST_PRICING",
        "Check the regular membership rules."
      );

    }

    // ========================================================
    // ACTIVATION COMPONENT
    //
    // $25 one-time activation
    // No referral commissions
    // No Founder pool contribution
    // ========================================================

    const activation = {

      ...base,

      kind: "enrollment",

      amountCents: activationCents,

      periods: []

    };

    // ========================================================
    // FIRST MONTH COMPONENT
    //
    // $20 first month
    //
    // Eligible allocation:
    //
    // $7 direct referral
    // $1 second-level referral
    // $2 Founder pool
    // $10 Card Leo
    // ========================================================

    const monthly = {

      ...base,

      paymentId:
        internal + initial.size,

      kind: "monthly",

      amountCents: firstMonthCents,

      periods: [first]

    };

    // ========================================================
    // RECORD ACTIVATION
    // ========================================================

    const entry =
      model.recordPayment(activation);

    if (entry.duplicate) {

      fail(
        "PAYMENT_REPLAY_CONFLICT",
        "Activation already recorded."
      );

    }

    // ========================================================
    // RECORD FIRST MONTH
    //
    // Restore the previous committed model if the monthly
    // component fails.
    // ========================================================

    try {

      const line =
        model.recordPayment(monthly);

      if (line.duplicate) {

        fail(
          "PAYMENT_REPLAY_CONFLICT",
          "First month already recorded."
        );

      }

    } catch (error) {

      model =
        createFinancialSandbox(options);

      for (
        const [method, saved] of history
      ) {

        model[method](
          structuredClone(saved)
        );

      }

      throw error;

    }

    // ========================================================
    // COMMIT BOTH PAYMENT COMPONENTS
    // ========================================================

    history.push(

      [
        "recordPayment",
        activation
      ],

      [
        "recordPayment",
        monthly
      ]

    );

    // ========================================================
    // COMBINED $45 PAYMENT RECEIPT
    // ========================================================

    const receipt = {

      ...base,

      kind: "initial_membership",

      amountCents,

      activationCents,

      firstMonthCents,

      periods: [first],

      nextBillingDate,

      paidAt,

      simulated: true,

      duplicate: false

    };

    initial.set(

      paymentId,

      structuredClone(receipt)

    );

    return receipt;

  }

  // ==========================================================
  // RECURRING MONTHLY MEMBERSHIP PAYMENT
  //
  // $20 per membership period
  // ==========================================================

  function simulateMonthlyPayment(input) {

    const base =
      payment(input, true);

    return write(

      "recordPayment",

      {

        ...base,

        kind: "monthly",

        amountCents:
          regular.monthlyCents,

        periods: [

          period(input.period)

        ]

      }

    );

  }

  // ==========================================================
  // FOUNDER LIFETIME MEMBERSHIP
  //
  // $1,000 one-time payment
  // No additional activation fee
  // No recurring monthly membership payment
  // ==========================================================

  function simulateFounderPayment(input) {

    return write(

      "recordPayment",

      {

        ...payment(input),

        kind: "founder",

        amountCents:
          founder.purchaseCents,

        periods: []

      }

    );

  }

  // ==========================================================
  // FAILED MONTHLY PAYMENT
  //
  // The financial sandbox handles benefit suspension and
  // preservation of referral relationships.
  // ==========================================================

  function simulateFailedPayment(input) {

    fields(

      input,

      "memberId",

      "period"

    );

    return write(

      "recordFailedMonthly",

      {

        memberId:
          id(input.memberId),

        period:
          period(input.period)

      }

    );

  }

  // ==========================================================
  // MEMBERSHIP REACTIVATION
  //
  // 1 missed month  = $20
  // 2 missed months = $40
  // 3 missed months = $60
  //
  // The activation fee is never charged again here.
  // ==========================================================

  function simulateReactivation(input) {

    const base =
      payment(input);

    const member =
      model.getMember(
        base.memberId
      );

    // ========================================================
    // FOUNDER EXEMPTION
    // ========================================================

    if (

      member.membershipType !== "regular"

    ) {

      fail(
        "FOUNDER_MONTHLY_EXEMPT",
        "Founders have no monthly arrears."
      );

    }

    // ========================================================
    // GET ALL MISSED MEMBERSHIP PERIODS
    // ========================================================

    const periods =
      member.missedPeriods;

    if (!periods.length) {

      fail(
        "NO_MISSED_PAYMENTS",
        "No missed payments."
      );

    }

    // ========================================================
    // CALCULATE TOTAL REACTIVATION PAYMENT
    // ========================================================

    return write(

      "recordPayment",

      {

        ...base,

        kind: "arrears",

        periods,

        amountCents:

          periods.length *

          regular.monthlyCents

      }

    );

  }

  // ==========================================================
  // REGISTER SIMULATED MEMBER
  // ==========================================================

  const registerMember = input =>

    write(
      "registerMember",
      input
    );

  // ==========================================================
  // LINK SIMULATED REFERRAL
  // ==========================================================

  const linkReferral = input =>

    write(
      "linkReferral",
      input
    );

  // ==========================================================
  // SIMULATE FOUNDER POOL DISTRIBUTION
  //
  // Eligibility and distribution calculations remain
  // controlled by the financial sandbox.
  // ==========================================================

  const simulatePoolDistribution = input =>

    write(
      "simulatePoolDistribution",
      input
    );

  // ==========================================================
  // FINANCIAL MODEL SNAPSHOT
  // ==========================================================

  const getSnapshot = () =>

    model.getSnapshot();

  // ==========================================================
  // ADVANCE SIMULATED CLOCK
  // ==========================================================

  function advanceTime(input) {

    fields(
      input,
      "at"
    );

    return write(

      "advanceTo",

      {

        at: input.at

      }

    );

  }

  // ==========================================================
  // GET SIMULATED MEMBER PROFILE
  // ==========================================================

  function getMemberProfile(input) {

    fields(
      input,
      "memberId"
    );

    return model.getMemberProfile({

      memberId:
        id(input.memberId)

    });

  }

  // ==========================================================
  // CHECK PAYOUT ELIGIBILITY
  // ==========================================================

  function checkPayout(input) {

    fields(
      input,
      "awardId"
    );

    return model.payoutEligibility({

      awardId:
        input.awardId

    });

  }

  // ==========================================================
  // SIMULATE PAYOUT
  //
  // No real money is transferred.
  // ==========================================================

  function simulatePayout(input) {

    fields(

      input,

      "requestId",

      "awardId"

    );

    return write(

      "simulatePayout",

      {

        requestId:
          id(input.requestId),

        awardId:
          input.awardId

      }

    );

  }

  // ==========================================================
  // SUPPORTED TESTING OPERATIONS
  // ==========================================================

  const operations = {

    register_member:
      registerMember,

    link_referral:
      linkReferral,

    // Existing command now handles $45.

    enrollment_payment:
      simulateEnrollment,

    // Explicit combined membership command.

    initial_membership:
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
      simulatePoolDistribution

  };

  // ==========================================================
  // EXECUTE TESTING COMMAND
  // ==========================================================

  function executeCommand(command) {

    fields(

      command,

      "operation",

      "input"

    );

    if (

      typeof command.operation !==
        "string" ||

      !Object.hasOwn(
        operations,
        command.operation
      )

    ) {

      fail(
        "UNKNOWN_TEST_COMMAND",
        "Unsupported testing operation."
      );

    }

    return operations[
      command.operation
    ](
      command.input
    );

  }

  // ==========================================================
  // PUBLIC TESTING SERVICE
  // ==========================================================

  return Object.freeze({

    registerMember,

    linkReferral,

    simulateEnrollment,

    simulateInitialMembership:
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

    getSnapshot

  });

}

// ============================================================
// REPLAY TESTING PAYMENT COMMANDS
//
// Runs a sequence of isolated financial simulations.
// ============================================================

export function replayTestingPayments(
  input = {}
) {

  fields(

    input,

    "startAt",

    "policy",

    "commands"

  );

  const commands =
    input.commands ?? [];

  // ==========================================================
  // COMMAND LIMIT PROTECTION
  // ==========================================================

  if (

    !Array.isArray(commands) ||

    commands.length > 500

  ) {

    fail(
      "INVALID_TEST_COMMANDS",
      "Supply at most 500 testing commands."
    );

  }

  // ==========================================================
  // CREATE SIMULATION
  // ==========================================================

  const service =
    createTestingPaymentsService(
      input
    );

  const results = [];

  // ==========================================================
  // EXECUTE EACH COMMAND
  // ==========================================================

  for (

    const [index, command]
    of commands.entries()

  ) {

    try {

      const result =
        service.executeCommand(
          command
        );

      results.push({

        index,

        operation:
          command.operation,

        success: true,

        result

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

        success: false,

        code:
          error.code,

        message:
          error.message

      });

    }

  }

  // ==========================================================
  // FINAL SIMULATION RESULTS
  // ==========================================================

  return {

    simulated: true,

    productionVerified: false,

    providerVerified: false,

    databaseVerified: false,

    success: results.every(
      result => result.success
    ),

    results,

    snapshot:
      service.getSnapshot()

  };

}

// ============================================================
// DEFAULT EXPORT
// ============================================================

export default createTestingPaymentsService;