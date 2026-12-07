// lib/testing-members.js

// ============================================================
// CARD LEO REWARDS
// FILE 116 — TESTING MEMBER MANAGEMENT
// ============================================================
//
// Server-side only.
//
// Includes:
// - Interactive testing administrator verification
// - Testing scenario creation
// - Individual test account creation
// - Bulk test account creation
// - Unique test email addresses
// - Regular and founder membership support
// - Personal referral links
// - Persistent Supabase records
// - Duplicate account prevention
// - Testing activity history
//
// ============================================================

import {
  createHash,
  timingSafeEqual,
} from "node:crypto";

import {
  authenticateTestingAdmin,
} from "./admin-auth.js";

import {
  normalizeStateCode,
} from "./program-rules.js";

// ============================================================
// CONSTANTS
// ============================================================

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const SOURCE = "testing-center";

const DOMAIN = "cardleo-test.invalid";

const MEMBER_COLUMNS =
  "id,first_name,last_name,email,state,status,source,signup_page,referral_code";

const SCENARIO_COLUMNS =
  "id,name,status,simulated_at,created_at,created_by_auth_user_id";

// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

// ============================================================
// TESTING MEMBER ERROR
// ============================================================

export class TestingMemberError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "TestingMemberError";

    this.status = status;

    this.code = code;
  }
}

function fail(status, code, message) {
  throw new TestingMemberError(
    status,
    code,
    message
  );
}

function invalid() {
  fail(
    400,
    "TESTING_MEMBER_INPUT_INVALID",
    "Provide valid test scenario and member fields."
  );
}

function unavailable() {
  fail(
    503,
    "TESTING_MEMBER_UNAVAILABLE",
    "The test member operation could not be confirmed. Retry with the same scenario, slot and password."
  );
}

function conflict() {
  fail(
    409,
    "TESTING_MEMBER_CONFLICT",
    "The requested scenario or member slot conflicts with an existing record."
  );
}

// ============================================================
// VALIDATE INPUT FIELDS
// ============================================================

function fields(input, allowed) {
  if (
    !input ||

    typeof input !== "object" ||

    Array.isArray(input) ||

    Object.keys(input).some(
      (key) => !allowed.includes(key)
    )
  ) {
    invalid();
  }
}

// ============================================================
// VALIDATE UUID
// ============================================================

function uuid(value) {
  if (!UUID.test(text(value))) {
    invalid();
  }

  return text(value).toLowerCase();
}

// ============================================================
// VALIDATE TEXT
// ============================================================

function boundedText(value, max) {
  const result = text(value);

  if (
    !result ||

    result.length > max ||

    /[\x00-\x1f\x7f]/.test(result)
  ) {
    invalid();
  }

  return result;
}

// ============================================================
// GENERATE PERMANENT TEST MEMBER ID
// ============================================================

function stableId(scenarioId, slot) {
  const hex = createHash("sha256")

    .update(
      `cardleo-testing-member:${scenarioId}:${slot}`
    )

    .digest("hex");

  return (
    `${hex.slice(0, 8)}-` +

    `${hex.slice(8, 12)}-` +

    `5${hex.slice(13, 16)}-` +

    `a${hex.slice(17, 20)}-` +

    `${hex.slice(20, 32)}`
  );
}

// ============================================================
// PASSWORD COMPATIBILITY
// ============================================================
//
// Synthetic account passwords use the current signup/login
// format until the coordinated authentication update.
//
// ============================================================

function passwordHash(password) {
  return createHash("sha256")

    .update(password)

    .digest("hex");
}

function equalHash(left, right) {
  if (
    !/^[a-f0-9]{64}$/.test(left || "") ||

    !/^[a-f0-9]{64}$/.test(right || "")
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(left),

    Buffer.from(right)
  );
}

// ============================================================
// VALIDATE TEST ACCOUNT DATA
// ============================================================

function memberInput(input) {
  fields(input, [
    "slotNumber",
    "firstName",
    "lastName",
    "state",
    "membershipType",
    "password",
  ]);

  // ==========================================================
  // VALIDATE SLOT NUMBER
  // ==========================================================

  if (
    !Number.isInteger(input.slotNumber) ||

    input.slotNumber < 1 ||

    input.slotNumber > 500 ||

    ![
      "regular",
      "founder",
    ].includes(input.membershipType) ||

    typeof input.password !== "string" ||

    input.password.length < 16 ||

    input.password.length > 128 ||

    !/[A-Z]/.test(input.password) ||

    !/[a-z]/.test(input.password) ||

    !/[0-9]/.test(input.password) ||

    /\s/.test(input.password)
  ) {
    invalid();
  }

  // ==========================================================
  // VALIDATE ENROLLMENT STATE
  // ==========================================================

  let state;

  try {
    state = normalizeStateCode(
      input.state
    );
  } catch {
    invalid();
  }

  // ==========================================================
  // RETURN VALIDATED TEST MEMBER
  // ==========================================================

  return {
    slotNumber:
      input.slotNumber,

    firstName:
      boundedText(
        input.firstName,
        100
      ),

    lastName:
      boundedText(
        input.lastName,
        100
      ),

    state,

    membershipType:
      input.membershipType,

    passwordHash:
      passwordHash(input.password),
  };
}

// ============================================================
// CREATE TESTING MEMBER SERVICE
// ============================================================

export function createTestingMembersService({
  authenticate = authenticateTestingAdmin,
} = {}) {
  // ==========================================================
  // SAFE DATABASE QUERY
  // ==========================================================

  async function query(request) {
    try {
      return await request;
    } catch {
      unavailable();
    }
  }

  // ==========================================================
  // FIND ADMINISTRATOR TESTING SCENARIO
  // ==========================================================

  async function scenarioFor(
    client,
    admin,
    id,
    active = true
  ) {
    const result = await query(
      client

        .from("clr_testing_scenarios")

        .select(SCENARIO_COLUMNS)

        .eq("id", id)

        .eq(
          "created_by_auth_user_id",
          admin.userId
        )

        .maybeSingle()
    );

    if (result.error) {
      unavailable();
    }

    if (!result.data) {
      fail(
        404,
        "TESTING_SCENARIO_NOT_FOUND",
        "Test scenario not found."
      );
    }

    if (
      active &&

      result.data.status !== "active"
    ) {
      conflict();
    }

    return result.data;
  }

  // ==========================================================
  // CREATE TESTING SCENARIO
  // ==========================================================

  async function createScenario(
    req,
    input
  ) {
    fields(input, [
      "scenarioId",
      "name",
    ]);

    const scenarioId = uuid(
      input.scenarioId
    );

    const name = boundedText(
      input.name,
      150
    );

    const {
      admin,
      client,
    } = await authenticate(req);

    // ========================================================
    // INSERT TESTING SCENARIO
    // ========================================================

    const result = await query(
      client

        .from("clr_testing_scenarios")

        .insert({
          id:
            scenarioId,

          name,

          created_by_auth_user_id:
            admin.userId,
        })

        .select(SCENARIO_COLUMNS)

        .single()
    );

    if (
      !result.error &&

      result.data
    ) {
      return {
        scenario:
          result.data,

        duplicate:
          false,
      };
    }

    // ========================================================
    // HANDLE DUPLICATE SCENARIOS
    // ========================================================

    if (
      result.error?.code !== "23505"
    ) {
      unavailable();
    }

    const existing = await scenarioFor(
      client,

      admin,

      scenarioId
    );

    if (existing.name !== name) {
      conflict();
    }

    return {
      scenario:
        existing,

      duplicate:
        true,
    };
  }

  // ==========================================================
  // FORMAT TEST MEMBER FOR ADMIN DASHBOARD
  // ==========================================================

  function publicMember(
    row,
    registration,
    configuration
  ) {
    return {
      id:
        row.id,

      scenarioId:
        registration.scenario_id,

      slotNumber:
        registration.slot_number,

      firstName:
        row.first_name,

      lastName:
        row.last_name,

      email:
        row.email,

      state:
        row.state,

      membershipType:
        row.signup_page === "founders.html"

          ? "founder"

          : "regular",

      status:
        row.status,

      referralCode:
        row.referral_code,

      loginUrl:
        `${configuration.siteOrigin}/login.html`,

      referralUrl:
        `${configuration.siteOrigin}/signup.html?ref=${encodeURIComponent(
          row.referral_code
        )}`,

      simulated:
        true,
    };
  }

  // ==========================================================
  // CREATE INDIVIDUAL TEST MEMBER
  // ==========================================================

  async function createOne(
    context,
    scenarioId,
    input
  ) {
    const {
      admin,

      client,

      configuration,
    } = context;

    // ========================================================
    // VERIFY SCENARIO OWNERSHIP
    // ========================================================

    await scenarioFor(
      client,

      admin,

      scenarioId
    );

    // ========================================================
    // GENERATE PERMANENT ACCOUNT IDENTIFIERS
    // ========================================================

    const id = stableId(
      scenarioId,

      input.slotNumber
    );

    // ========================================================
    // GENERATE SYNTHETIC EMAIL
    // ========================================================

    const email =
      `member-${id}@${DOMAIN}`;

    // ========================================================
    // DETERMINE REGULAR OR FOUNDER ACCOUNT
    // ========================================================

    const signupPage =
      input.membershipType === "founder"

        ? "founders.html"

        : "signup.html";

    // ========================================================
    // GENERATE UNIQUE REFERRAL CODE
    // ========================================================

    const referralCode =
      `cl-${id.replace(/-/g, "")}`;

    // ========================================================
    // LOOK UP EXISTING TEST ACCOUNT
    // ========================================================

    const lookup = async () =>
      query(
        client

          .from("signups")

          .select(
            `${MEMBER_COLUMNS},password_hash`
          )

          .eq("id", id)

          .maybeSingle()
      );

    let result = await lookup();

    if (result.error) {
      unavailable();
    }

    let row = result.data;

    // ========================================================
    // CREATE NEW TEST SIGNUP
    // ========================================================

    if (!row) {
      const payload = {
        id,

        first_name:
          input.firstName,

        last_name:
          input.lastName,

        full_name:
          `${input.firstName} ${input.lastName}`,

        email,

        state:
          input.state,

        agreed:
          true,

        status:
          "pending",

        source:
          SOURCE,

        signup_page:
          signupPage,

        password_hash:
          input.passwordHash,

        referral_code:
          referralCode,

        portal_user_id:
          null,

        portal_login_url:
          "/portal/index.html",
      };

      result = await query(
        client

          .from("signups")

          .insert(payload)

          .select(
            `${MEMBER_COLUMNS},password_hash`
          )

          .single()
      );

      // ======================================================
      // HANDLE CONCURRENT OR DUPLICATE ACCOUNT CREATION
      // ======================================================

      if (
        result.error?.code === "23505"
      ) {
        result = await lookup();
      }

      if (
        result.error ||

        !result.data
      ) {
        unavailable();
      }

      row = result.data;
    }

    // ========================================================
    // VERIFY EXISTING ACCOUNT IDENTITY
    // ========================================================

    if (
      row.id !== id ||

      row.source !== SOURCE ||

      row.email !== email ||

      row.first_name !== input.firstName ||

      row.last_name !== input.lastName ||

      row.state !== input.state ||

      row.signup_page !== signupPage ||

      row.referral_code !== referralCode ||

      !equalHash(
        row.password_hash,

        input.passwordHash
      )
    ) {
      conflict();
    }

    // ========================================================
    // RECHECK TESTING SCENARIO
    // ========================================================

    await scenarioFor(
      client,

      admin,

      scenarioId
    );

    // ========================================================
    // REGISTER ACCOUNT WITH TESTING SCENARIO
    // ========================================================

    const registration = {
      scenario_id:
        scenarioId,

      signup_id:
        id,

      slot_number:
        input.slotNumber,

      created_by_auth_user_id:
        admin.userId,
    };

    const saved = await query(
      client

        .from("clr_testing_members")

        .insert(registration)

        .select("*")

        .single()
    );

    if (
      saved.error?.code === "23505"
    ) {
      const previous = await query(
        client

          .from("clr_testing_members")

          .select("*")

          .eq(
            "scenario_id",
            scenarioId
          )

          .eq(
            "slot_number",
            input.slotNumber
          )

          .maybeSingle()
      );

      if (previous.error) {
        unavailable();
      }

      if (
        previous.data?.signup_id !== id ||

        previous.data.created_by_auth_user_id !==
          admin.userId
      ) {
        conflict();
      }
    }

    else if (
      saved.error ||

      !saved.data
    ) {
      unavailable();
    }

    // ========================================================
    // FORMAT PUBLIC TEST ACCOUNT INFORMATION
    // ========================================================

    const member = publicMember(
      row,

      registration,

      configuration
    );

    // ========================================================
    // RECORD TEST ACCOUNT CREATION EVENT
    // ========================================================

    const event = {
      scenario_id:
        scenarioId,

      actor_auth_user_id:
        admin.userId,

      signup_id:
        id,

      request_key:
        id,

      event_type:
        "create_member",

      status:
        "succeeded",

      input: {
        slotNumber:
          input.slotNumber,
      },

      result: {
        signupId:
          id,
      },

      finished_at:
        new Date().toISOString(),
    };

    const evidence = await query(
      client

        .from("clr_testing_events")

        .insert(event)

        .select("id")

        .single()
    );

    // ========================================================
    // PROTECT AGAINST DUPLICATE TESTING EVENTS
    // ========================================================

    if (
      evidence.error?.code === "23505"
    ) {
      const previous = await query(
        client

          .from("clr_testing_events")

          .select(
            "signup_id,event_type,status"
          )

          .eq(
            "scenario_id",
            scenarioId
          )

          .eq(
            "request_key",
            id
          )

          .maybeSingle()
      );

      if (previous.error) {
        unavailable();
      }

      if (
        previous.data?.signup_id !== id ||

        previous.data.event_type !==
          "create_member" ||

        previous.data.status !==
          "succeeded"
      ) {
        conflict();
      }
    }

    else if (
      evidence.error ||

      !evidence.data
    ) {
      unavailable();
    }

    // ========================================================
    // RETURN TEST MEMBER
    // ========================================================

    return {
      member,

      duplicate:
        saved.error?.code === "23505",
    };
  }

  // ==========================================================
  // CREATE INDIVIDUAL OR BULK TEST ACCOUNTS
  // ==========================================================

  async function createMembers(
    req,
    input
  ) {
    fields(input, [
      "scenarioId",
      "members",
    ]);

    const scenarioId = uuid(
      input.scenarioId
    );

    // ========================================================
    // MAXIMUM 50 MEMBERS PER BATCH
    // ========================================================

    if (
      !Array.isArray(input.members) ||

      input.members.length < 1 ||

      input.members.length > 50
    ) {
      invalid();
    }

    // ========================================================
    // VALIDATE ALL MEMBERS BEFORE CREATION
    // ========================================================

    const members =
      input.members.map(memberInput);

    const uniqueSlots = new Set(
      members.map(
        (member) =>
          member.slotNumber
      )
    );

    if (
      uniqueSlots.size !== members.length
    ) {
      invalid();
    }

    // ========================================================
    // VERIFY ADMINISTRATOR AND STAGING DATABASE
    // ========================================================

    const context =
      await authenticate(req);

    await scenarioFor(
      context.client,

      context.admin,

      scenarioId
    );

    // ========================================================
    // CREATE EACH TEST ACCOUNT
    // ========================================================

    const results = [];

    for (const member of members) {
      const result = await createOne(
        context,

        scenarioId,

        member
      );

      results.push(result);
    }

    // ========================================================
    // RETURN BULK CREATION RESULTS
    // ========================================================

    return {
      scenarioId,

      members:
        results,

      count:
        results.length,

      simulated:
        true,
    };
  }

  // ==========================================================
  // LIST TEST MEMBERS IN SCENARIO
  // ==========================================================

  async function listMembers(
    req,
    input
  ) {
    fields(input, [
      "scenarioId",
    ]);

    const scenarioId = uuid(
      input.scenarioId
    );

    const {
      admin,

      client,

      configuration,
    } = await authenticate(req);

    // ========================================================
    // VERIFY SCENARIO ACCESS
    // ========================================================

    const scenario = await scenarioFor(
      client,

      admin,

      scenarioId,

      false
    );

    // ========================================================
    // LOAD REGISTERED TEST ACCOUNTS
    // ========================================================

    const result = await query(
      client

        .from("clr_testing_members")

        .select(
          `scenario_id,signup_id,slot_number,member:signups(${MEMBER_COLUMNS})`
        )

        .eq(
          "scenario_id",
          scenarioId
        )

        .order("slot_number")

        .limit(500)
    );

    if (
      result.error ||

      !Array.isArray(result.data)
    ) {
      unavailable();
    }

    // ========================================================
    // VALIDATE AND FORMAT TEST ACCOUNTS
    // ========================================================

    const members = result.data.map(
      (item) => {
        if (
          item.member?.id !== item.signup_id ||

          item.member.source !== SOURCE
        ) {
          unavailable();
        }

        return publicMember(
          item.member,

          item,

          configuration
        );
      }
    );

    // ========================================================
    // RETURN COMPLETE TEST ACCOUNT LIST
    // ========================================================

    return {
      scenario,

      members,

      count:
        members.length,

      simulated:
        true,
    };
  }

  // ==========================================================
  // TESTING MEMBER SERVICE METHODS
  // ==========================================================

  return Object.freeze({
    createScenario,

    createMembers,

    listMembers,
  });
}

// ============================================================
// DEFAULT TESTING MEMBER SERVICE
// ============================================================

export const testingMembers =
  createTestingMembersService();

export default testingMembers;