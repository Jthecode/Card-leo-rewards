/**
 * ============================================================
 * CARD LEO REWARDS
 * FILE 150 — TESTING MEMBER MANAGEMENT
 * ============================================================
 *
 * Path:
 * lib/testing-members.js
 *
 * Server-side only.
 *
 * Supports:
 * - Testing administrator verification
 * - Testing scenario creation
 * - Individual test account registration
 * - Bulk test account registration
 * - Synthetic email addresses
 * - Regular memberships
 * - Founder memberships
 * - Personal referral codes
 * - Personal referral links
 * - Automatic sponsor assignment
 * - Multiple direct referrals
 * - Multi-level referral relationships
 * - Persistent database records
 * - Duplicate prevention
 * - Testing activity history
 *
 * Financial activation is handled by the existing
 * testing membership and payment services.
 *
 * ============================================================
 */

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

/* ============================================================
   CONSTANTS
============================================================ */

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const SOURCE =
  "testing-center";

const DOMAIN =
  "cardleo-test.invalid";

const REFERRAL_CODE =
  /^cl-[a-f0-9]{32}$/;

const MEMBER_COLUMNS = [
  "id",
  "first_name",
  "last_name",
  "email",
  "state",
  "status",
  "source",
  "signup_page",
  "referral_code",
].join(",");

const SCENARIO_COLUMNS = [
  "id",
  "name",
  "status",
  "simulated_at",
  "created_at",
  "created_by_auth_user_id",
].join(",");

/* ============================================================
   TEXT NORMALIZATION
============================================================ */

function text(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

/* ============================================================
   TESTING MEMBER ERROR
============================================================ */

export class TestingMemberError extends Error {
  constructor(
    status,
    code,
    message,
    details = null
  ) {
    super(message);

    this.name =
      "TestingMemberError";

    this.status =
      status;

    this.code =
      code;

    this.details =
      details;
  }
}

/* ============================================================
   ERROR HELPERS
============================================================ */

function fail(
  status,
  code,
  message,
  details
) {
  throw new TestingMemberError(
    status,
    code,
    message,
    details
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

function referralError(
  message =
    "Use a valid referral code from this scenario."
) {
  fail(
    400,

    "TESTING_REFERRAL_NOT_FOUND",

    message,

    {
      referralCode: message,
    }
  );
}

/* ============================================================
   FIELD VALIDATION
============================================================ */

function fields(
  input,
  allowed
) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||

    Object.keys(input).some(
      key => !allowed.includes(key)
    )
  ) {
    invalid();
  }
}

/* ============================================================
   UUID VALIDATION
============================================================ */

function uuid(value) {
  const normalized =
    text(value);

  if (!UUID.test(normalized)) {
    invalid();
  }

  return normalized.toLowerCase();
}

/* ============================================================
   TEXT VALIDATION
============================================================ */

function boundedText(
  value,
  max
) {
  const result =
    text(value);

  if (
    !result ||
    result.length > max ||
    /[\x00-\x1f\x7f]/.test(result)
  ) {
    invalid();
  }

  return result;
}

/* ============================================================
   DETERMINISTIC IDENTIFIERS
============================================================ */

function deterministicId(seed) {
  const hex = createHash("sha256")
    .update(seed)
    .digest("hex");

  return (
    `${hex.slice(0, 8)}-` +
    `${hex.slice(8, 12)}-` +
    `5${hex.slice(13, 16)}-` +
    `a${hex.slice(17, 20)}-` +
    `${hex.slice(20, 32)}`
  );
}

function stableId(
  scenarioId,
  slot
) {
  return deterministicId(
    `cardleo-testing-member:${scenarioId}:${slot}`
  );
}

/* ============================================================
   PASSWORD HASHING

   Compatible with the existing member login system.
============================================================ */

function passwordHash(password) {
  return createHash("sha256")
    .update(password)
    .digest("hex");
}

function equalHash(
  left,
  right
) {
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

/* ============================================================
   VALIDATE TEST MEMBER INPUT
============================================================ */

function memberInput(input) {
  fields(input, [
    "slotNumber",
    "firstName",
    "lastName",
    "state",
    "membershipType",
    "password",
  ]);

  /* ----------------------------------------------------------
     SLOT NUMBER
  ---------------------------------------------------------- */

  if (
    !Number.isInteger(input.slotNumber) ||
    input.slotNumber < 1 ||
    input.slotNumber > 500
  ) {
    invalid();
  }

  /* ----------------------------------------------------------
     MEMBERSHIP TYPE
  ---------------------------------------------------------- */

  if (
    ![
      "regular",
      "founder",
    ].includes(input.membershipType)
  ) {
    invalid();
  }

  /* ----------------------------------------------------------
     PASSWORD
  ---------------------------------------------------------- */

  if (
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

  /* ----------------------------------------------------------
     ENROLLMENT STATE
  ---------------------------------------------------------- */

  let state;

  try {
    state = normalizeStateCode(
      input.state
    );
  } catch {
    invalid();
  }

  /* ----------------------------------------------------------
     VALIDATED MEMBER
  ---------------------------------------------------------- */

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

/* ============================================================
   TESTING MEMBER SERVICE
============================================================ */

export function createTestingMembersService({
  authenticate = authenticateTestingAdmin,
} = {}) {
  /* ==========================================================
     DATABASE REQUEST
  ========================================================== */

  async function query(request) {
    try {
      return await request;
    } catch {
      unavailable();
    }
  }

  /* ==========================================================
     VERIFY SCENARIO OWNERSHIP
  ========================================================== */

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

  /* ==========================================================
     CREATE TEST SCENARIO
  ========================================================== */

  async function createScenario(
    req,
    input
  ) {
    fields(input, [
      "scenarioId",
      "name",
    ]);

    const scenarioId =
      uuid(input.scenarioId);

    const name =
      boundedText(
        input.name,
        150
      );

    const {
      admin,
      client,
    } = await authenticate(req);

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

    if (
      result.error?.code !== "23505"
    ) {
      unavailable();
    }

    /* --------------------------------------------------------
       EXISTING SCENARIO RECOVERY
    -------------------------------------------------------- */

    const existing =
      await scenarioFor(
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

  /* ==========================================================
     PUBLIC TEST MEMBER PROFILE
  ========================================================== */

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
        `${configuration.siteOrigin}/signup.html` +
        `?ref=${encodeURIComponent(row.referral_code)}` +
        `&scenarioId=${encodeURIComponent(registration.scenario_id)}`,

      simulated:
        true,
    };
  }

  /* ==========================================================
     CREATE INDIVIDUAL TEST MEMBER
  ========================================================== */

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

    /* --------------------------------------------------------
       VERIFY ACTIVE SCENARIO
    -------------------------------------------------------- */

    await scenarioFor(
      client,
      admin,
      scenarioId
    );

    /* --------------------------------------------------------
       GENERATE SYNTHETIC IDENTITY
    -------------------------------------------------------- */

    const id =
      stableId(
        scenarioId,
        input.slotNumber
      );

    const email =
      `member-${id}@${DOMAIN}`;

    const signupPage =
      input.membershipType === "founder"
        ? "founders.html"
        : "signup.html";

    const referralCode =
      `cl-${id.replace(/-/g, "")}`;

    /* --------------------------------------------------------
       FIND EXISTING TEST MEMBER
    -------------------------------------------------------- */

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

    let result =
      await lookup();

    if (result.error) {
      unavailable();
    }

    let row =
      result.data;

    /* --------------------------------------------------------
       INSERT NEW TEST MEMBER
    -------------------------------------------------------- */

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

      /* ------------------------------------------------------
         CONCURRENT DUPLICATE RECOVERY
      ------------------------------------------------------ */

      if (
        result.error?.code === "23505"
      ) {
        result =
          await lookup();
      }

      if (
        result.error ||
        !result.data
      ) {
        unavailable();
      }

      row =
        result.data;
    }

    /* --------------------------------------------------------
       VERIFY SAVED SYNTHETIC ACCOUNT
    -------------------------------------------------------- */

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

    /* --------------------------------------------------------
       REVERIFY SCENARIO
    -------------------------------------------------------- */

    await scenarioFor(
      client,
      admin,
      scenarioId
    );

    /* --------------------------------------------------------
       REGISTER MEMBER WITH TEST SCENARIO
    -------------------------------------------------------- */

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

    /* --------------------------------------------------------
       VERIFY DUPLICATE REGISTRATION
    -------------------------------------------------------- */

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
    } else if (
      saved.error ||
      !saved.data
    ) {
      unavailable();
    }

    /* --------------------------------------------------------
       GENERATE MEMBER PROFILE
    -------------------------------------------------------- */

    const member =
      publicMember(
        row,
        registration,
        configuration
      );

    /* --------------------------------------------------------
       CREATE MEMBER REGISTRATION EVIDENCE
    -------------------------------------------------------- */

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

    /* --------------------------------------------------------
       VERIFY EXISTING REGISTRATION EVIDENCE
    -------------------------------------------------------- */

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
    } else if (
      evidence.error ||
      !evidence.data
    ) {
      unavailable();
    }

    /* --------------------------------------------------------
       RETURN SAVED TEST MEMBER
    -------------------------------------------------------- */

    return {
      member,

      duplicate:
        saved.error?.code === "23505",
    };
  }

  /* ==========================================================
     RESOLVE TEST REFERRAL SPONSOR

     Verifies that the sponsor belongs to the same
     testing scenario and administrator.
  ========================================================== */

  async function resolveSponsor(
    context,
    scenarioId,
    code
  ) {
    const {
      admin,
      client,
    } = context;

    /* --------------------------------------------------------
       EXTRACT GENERATED MEMBER IDENTIFIER
    -------------------------------------------------------- */

    const hex =
      code.slice(3);

    const id =
      `${hex.slice(0, 8)}-` +
      `${hex.slice(8, 12)}-` +
      `${hex.slice(12, 16)}-` +
      `${hex.slice(16, 20)}-` +
      `${hex.slice(20)}`;

    /* --------------------------------------------------------
       FIND REGISTERED SPONSOR
    -------------------------------------------------------- */

    const result = await query(
      client
        .from("clr_testing_members")
        .select(
          "scenario_id," +
          "signup_id," +
          "slot_number," +
          "created_by_auth_user_id," +
          `member:signups(${MEMBER_COLUMNS})`
        )
        .eq(
          "scenario_id",
          scenarioId
        )
        .eq(
          "signup_id",
          id
        )
        .maybeSingle()
    );

    if (result.error) {
      unavailable();
    }

    const registration =
      result.data;

    const row =
      registration?.member;

    /* --------------------------------------------------------
       VERIFY SPONSOR IDENTITY AND SCENARIO
    -------------------------------------------------------- */

    if (
      !registration ||

      registration.created_by_auth_user_id !==
        admin.userId ||

      row?.id !== id ||

      row.source !== SOURCE ||

      row.email !==
        `member-${id}@${DOMAIN}` ||

      row.referral_code !== code ||

      stableId(
        scenarioId,
        registration.slot_number
      ) !== id
    ) {
      referralError();
    }

    return id;
  }

  /* ==========================================================
     ATTACH PERMANENT TEST REFERRAL SPONSOR
  ========================================================== */

  async function attachSponsor(
    context,
    scenarioId,
    memberId,
    sponsorId
  ) {
    const {
      admin,
      client,
    } = context;

    /* --------------------------------------------------------
       VERIFY ACTIVE SCENARIO
    -------------------------------------------------------- */

    await scenarioFor(
      client,
      admin,
      scenarioId
    );

    /* --------------------------------------------------------
       DETERMINISTIC REFERRAL REQUEST KEY
    -------------------------------------------------------- */

    const requestKey =
      deterministicId(
        `cardleo-testing-referral:${scenarioId}:${memberId}:${sponsorId}`
      );

    /* --------------------------------------------------------
       EXECUTE EXISTING REFERRAL DATABASE PROCEDURE

       Database checks:
       - Permanent sponsor assignment
       - Duplicate referral prevention
       - Referral cycle prevention
       - Referral assignment before payment
    -------------------------------------------------------- */

    const result = await query(
      client.rpc(
        "clr_link_referral",
        {
          p_recruit:
            memberId,

          p_sponsor:
            sponsorId,
        }
      )
    );

    /* --------------------------------------------------------
       HANDLE REFERRAL RELATIONSHIP ERRORS
    -------------------------------------------------------- */

    if (result.error) {
      const messages = {
        CLR_SPONSOR_IS_PERMANENT:
          "This test account already has a permanent sponsor.",

        CLR_REFERRAL_CYCLE:
          "This relationship would create a referral cycle.",

        CLR_CANNOT_ATTACH_SPONSOR_AFTER_PAYMENT:
          "Assign the sponsor before recording a payment.",

        CLR_INVALID_REFERRAL:
          "The referral relationship is invalid.",
      };

      if (
        Object.hasOwn(
          messages,
          result.error.message
        )
      ) {
        const message =
          messages[result.error.message];

        fail(
          409,

          "TESTING_MEMBER_CONFLICT",

          message,

          {
            referralCode:
              message,
          }
        );
      }

      unavailable();
    }

    if (
      result.data?.linked !== true
    ) {
      unavailable();
    }

    /* --------------------------------------------------------
       SAVE REFERRAL ACTIVITY HISTORY
    -------------------------------------------------------- */

    const event = {
      scenario_id:
        scenarioId,

      actor_auth_user_id:
        admin.userId,

      signup_id:
        memberId,

      request_key:
        requestKey,

      event_type:
        "link_referral",

      status:
        "succeeded",

      input: {
        referrerId:
          sponsorId,
      },

      result: {
        linked:
          true,

        referrerId:
          sponsorId,
      },

      finished_at:
        new Date().toISOString(),
    };

    const saved = await query(
      client
        .from("clr_testing_events")
        .insert(event)
        .select("id")
        .single()
    );

    /* --------------------------------------------------------
       VERIFY EXISTING REFERRAL EVIDENCE
    -------------------------------------------------------- */

    if (
      saved.error?.code === "23505"
    ) {
      const previous = await query(
        client
          .from("clr_testing_events")
          .select(
            "signup_id," +
            "actor_auth_user_id," +
            "event_type," +
            "status," +
            "input," +
            "result"
          )
          .eq(
            "scenario_id",
            scenarioId
          )
          .eq(
            "request_key",
            requestKey
          )
          .maybeSingle()
      );

      if (previous.error) {
        unavailable();
      }

      const row =
        previous.data;

      if (
        row?.signup_id !== memberId ||

        row.actor_auth_user_id !==
          admin.userId ||

        row.event_type !==
          "link_referral" ||

        row.status !==
          "succeeded" ||

        row.input?.referrerId !==
          sponsorId ||

        row.result?.linked !== true ||

        row.result?.referrerId !==
          sponsorId
      ) {
        conflict();
      }
    } else if (
      saved.error ||
      !saved.data
    ) {
      unavailable();
    }
  }

  /* ==========================================================
     CREATE SINGLE OR MULTIPLE TEST MEMBERS

     Bulk registration:
       Maximum 50 accounts per request.

     Manual registration:
       One member with an optional sponsor referral code.

     Scenario:
       Maximum 500 member slots.
  ========================================================== */

  async function createMembers(
    req,
    input
  ) {
    /* --------------------------------------------------------
       VALIDATE REQUEST FIELDS
    -------------------------------------------------------- */

    fields(input, [
      "scenarioId",
      "members",
      "referralCode",
    ]);

    /* --------------------------------------------------------
       VALIDATE SCENARIO ID
    -------------------------------------------------------- */

    const scenarioId =
      uuid(input.scenarioId);

    /* --------------------------------------------------------
       VALIDATE MEMBER COUNT
    -------------------------------------------------------- */

    if (
      !Array.isArray(input.members) ||
      input.members.length < 1 ||
      input.members.length > 50
    ) {
      invalid();
    }

    /* --------------------------------------------------------
       VALIDATE ALL MEMBERS
    -------------------------------------------------------- */

    const members =
      input.members.map(memberInput);

    /* --------------------------------------------------------
       PREVENT DUPLICATE MEMBER SLOTS
    -------------------------------------------------------- */

    if (
      new Set(
        members.map(
          member => member.slotNumber
        )
      ).size !== members.length
    ) {
      invalid();
    }

    /* --------------------------------------------------------
       NORMALIZE OPTIONAL REFERRAL CODE
    -------------------------------------------------------- */

    const referralCode =
      text(input.referralCode)
        .toLowerCase();

    if (
      input.referralCode !== undefined &&

      (
        typeof input.referralCode !== "string" ||

        !REFERRAL_CODE.test(
          referralCode
        )
      )
    ) {
      referralError();
    }

    /* --------------------------------------------------------
       SINGLE-MEMBER REFERRAL REGISTRATION
    -------------------------------------------------------- */

    if (
      referralCode &&
      members.length !== 1
    ) {
      invalid();
    }

    /* --------------------------------------------------------
       AUTHENTICATE TESTING ADMINISTRATOR
    -------------------------------------------------------- */

    const context =
      await authenticate(req);

    /* --------------------------------------------------------
       VERIFY SCENARIO OWNERSHIP
    -------------------------------------------------------- */

    await scenarioFor(
      context.client,
      context.admin,
      scenarioId
    );

    /* --------------------------------------------------------
       VERIFY SPONSOR BEFORE CREATING MEMBER
    -------------------------------------------------------- */

    const sponsorId =
      referralCode
        ? await resolveSponsor(
            context,
            scenarioId,
            referralCode
          )
        : null;

    /* --------------------------------------------------------
       PREVENT SELF REFERRALS
    -------------------------------------------------------- */

    if (
      sponsorId &&

      sponsorId === stableId(
        scenarioId,
        members[0].slotNumber
      )
    ) {
      referralError(
        "A test member cannot refer themselves."
      );
    }

    /* --------------------------------------------------------
       CREATE TEST MEMBERS
    -------------------------------------------------------- */

    const results = [];

    for (const member of members) {
      const entry =
        await createOne(
          context,
          scenarioId,
          member
        );

      /* ------------------------------------------------------
         ATTACH REFERRAL SPONSOR
      ------------------------------------------------------ */

      if (sponsorId) {
        await attachSponsor(
          context,
          scenarioId,
          entry.member.id,
          sponsorId
        );

        entry.referralLinked =
          true;
      }

      results.push(entry);
    }

    /* --------------------------------------------------------
       RETURN CREATION RESULTS
    -------------------------------------------------------- */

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

  /* ==========================================================
     LIST TEST MEMBERS
  ========================================================== */

  async function listMembers(
    req,
    input
  ) {
    /* --------------------------------------------------------
       VALIDATE INPUT
    -------------------------------------------------------- */

    fields(input, [
      "scenarioId",
    ]);

    const scenarioId =
      uuid(input.scenarioId);

    /* --------------------------------------------------------
       AUTHENTICATE ADMINISTRATOR
    -------------------------------------------------------- */

    const {
      admin,
      client,
      configuration,
    } = await authenticate(req);

    /* --------------------------------------------------------
       VERIFY SCENARIO OWNERSHIP
    -------------------------------------------------------- */

    const scenario =
      await scenarioFor(
        client,
        admin,
        scenarioId,
        false
      );

    /* --------------------------------------------------------
       LOAD REGISTERED MEMBERS
    -------------------------------------------------------- */

    const result = await query(
      client
        .from("clr_testing_members")
        .select(
          "scenario_id," +
          "signup_id," +
          "slot_number," +
          `member:signups(${MEMBER_COLUMNS})`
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

    /* --------------------------------------------------------
       VALIDATE AND SANITIZE MEMBER PROFILES
    -------------------------------------------------------- */

    const members =
      result.data.map(item => {
        if (
          item.member?.id !==
            item.signup_id ||

          item.member.source !==
            SOURCE
        ) {
          unavailable();
        }

        return publicMember(
          item.member,
          item,
          configuration
        );
      });

    /* --------------------------------------------------------
       RETURN SCENARIO AND MEMBER LIST
    -------------------------------------------------------- */

    return {
      scenario,

      members,

      count:
        members.length,

      simulated:
        true,
    };
  }

  /* ==========================================================
     PUBLIC SERVICE METHODS
  ========================================================== */

  return Object.freeze({
    createScenario,

    createMembers,

    listMembers,
  });
}

/* ============================================================
   DEFAULT TESTING MEMBER SERVICE
============================================================ */

export const testingMembers =
  createTestingMembersService();

export default testingMembers;