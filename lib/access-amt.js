// lib/access-amt.js
//
// Card Leo Rewards
// Access Development AMT synchronization
//
// Server-side only.
//
// Production Organization Customer ID: 2002479
// Production Program Customer ID:      200783
//
// Preserve member customer identifier capitalization.
// Only confirmed provider responses may activate benefits.

export function createAccessAmtService({

  getMemberEntitlements = async (memberId) =>
    (await import("./member-entitlements.js"))
      .getMemberEntitlements(memberId),

  fetchImpl = (...args) => globalThis.fetch(...args),

} = {}) {

  /* ==========================================================
     VERIFIED INTERNAL STATE
  ========================================================== */

  const verifiedStates = new WeakMap();

  const verifiedResults = new WeakMap();

  const verifiedFailures = new WeakMap();


  /* ==========================================================
     ACCESS DEVELOPMENT CONFIGURATION
  ========================================================== */

  const DEFAULT_STAGE_BASE_URL =
    "https://amt-stage.accessdevelopment.com/api/v1";

  const DEFAULT_PRODUCTION_BASE_URL =
    "https://amt.accessdevelopment.com/api/v1";

  const DEFAULT_AMT_ENDPOINT_PATH = "/imports";

  const DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER =
    "2002479";

  const DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER =
    "200783";

  const DEFAULT_TIMEOUT_MS = 20000;

  const MAX_MEMBER_IDENTIFIER_LENGTH = 64;

  const OPEN_STATUS = "OPEN";

  const SUSPEND_STATUS = "SUSPEND";


  /* ==========================================================
     CARD LEO MEMBERSHIP STATUSES
  ========================================================== */

  const ACTIVE_STATUSES = new Set([
    "active",
    "approved",
    "paid",
    "current",
    "complete",
    "completed",
    "succeeded",
    "auto_approved",
  ]);

  const BLOCKED_STATUSES = new Set([
    "inactive",
    "disabled",
    "suspended",
    "paused",
    "denied",
    "closed",
    "cancelled",
    "canceled",
  ]);

  const UNPAID_STATUSES = new Set([
    "unpaid",
    "payment_pending",
    "pending_payment",
    "requires_payment",
    "incomplete",
    "incomplete_expired",
    "past_due",
    "failed",
    "payment_failed",
  ]);


  /* ==========================================================
     NORMALIZATION HELPERS
  ========================================================== */

  function normalizeString(value) {
    return String(value ?? "").trim();
  }


  function normalizeEmail(value) {
    return normalizeString(value).toLowerCase();
  }


  function normalizeStatus(value) {
    return normalizeString(value).toUpperCase();
  }


  function normalizeLowerStatus(value) {
    return normalizeString(value).toLowerCase();
  }


  function normalizeBoolean(
    value,
    fallback = false
  ) {

    if (typeof value === "boolean") {
      return value;
    }

    if (typeof value === "number") {
      return value !== 0;
    }

    const normalized =
      normalizeLowerStatus(value);

    if (
      [
        "true",
        "1",
        "yes",
        "y",
        "on",
        "enabled",
      ].includes(normalized)
    ) {
      return true;
    }

    if (
      [
        "false",
        "0",
        "no",
        "n",
        "off",
        "disabled",
      ].includes(normalized)
    ) {
      return false;
    }

    return fallback;
  }


  function normalizePositiveInteger(
    value,
    fallback = 0
  ) {

    const parsed = Number(value);

    return Number.isSafeInteger(parsed) &&
      parsed > 0

      ? parsed

      : fallback;
  }


  function onlyAlphaNumeric(value) {

    return normalizeString(value)
      .replace(/[^a-zA-Z0-9]/g, "");

  }


  function isValidEmail(value) {

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      .test(normalizeEmail(value));

  }


  function isObject(value) {

    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    );

  }


  function getEnv(name, fallback = "") {

    return normalizeString(
      process.env[name] ?? fallback
    );

  }


  function cleanBaseUrl(value) {

    return normalizeString(value)
      .replace(/\/+$/, "");

  }


  function normalizeEndpointPath(value) {

    const path = normalizeString(value);

    if (
      !path ||
      path === "/" ||
      ["root", "base"].includes(
        path.toLowerCase()
      )
    ) {
      return DEFAULT_AMT_ENDPOINT_PATH;
    }

    return path.startsWith("/")
      ? path
      : `/${path}`;

  }


  /* ==========================================================
     ERROR HANDLING
  ========================================================== */

  function accessError(
    message,
    code,
    status = 500,
    name = "AccessAmtError"
  ) {

    const error = new Error(message);

    error.name = name;

    error.code = code;

    error.status = status;

    return error;

  }


  function getMemberEmail(member = {}) {

    return normalizeEmail(
      member?.email ||
      member?.email_address ||
      member?.emailAddress
    );

  }


  /* ==========================================================
     ENVIRONMENT CONFIGURATION
  ========================================================== */

  function getAccessEnvironment() {

    const environment = getEnv(
      "ACCESS_ENVIRONMENT",
      "stage"
    ).toLowerCase();

    return [
      "production",
      "prod",
      "live",
    ].includes(environment)

      ? "production"

      : "stage";

  }


  function isAccessProduction() {

    return getAccessEnvironment() ===
      "production";

  }


  function isAccessStage() {

    return !isAccessProduction();

  }


  function getAccessAmtToken() {

    return getEnv("ACCESS_AMT_API_TOKEN");

  }


  function hasAccessAmtToken() {

    return Boolean(getAccessAmtToken());

  }


  function isAccessAmtEnabled() {

    const configured = getEnv(
      "ACCESS_AMT_ENABLED"
    );

    return configured

      ? normalizeBoolean(configured, false)

      : hasAccessAmtToken();

  }


  /* ==========================================================
     ACCESS AMT URL CONFIGURATION
  ========================================================== */

  function getAccessAmtBaseUrl() {

    const configured = getEnv(
      "ACCESS_AMT_BASE_URL"
    );

    return cleanBaseUrl(

      configured ||

      (
        isAccessProduction()

          ? DEFAULT_PRODUCTION_BASE_URL

          : DEFAULT_STAGE_BASE_URL
      )

    );

  }


  function getAccessAmtEndpointPath() {

    return normalizeEndpointPath(
      getEnv("ACCESS_AMT_ENDPOINT_PATH")
    );

  }


  function getAccessAmtUrl() {

    const baseUrl = getAccessAmtBaseUrl();

    const endpointPath =
      getAccessAmtEndpointPath();

    if (baseUrl.endsWith("/imports")) {
      return baseUrl;
    }

    return `${baseUrl}${endpointPath}`;

  }


  /* ==========================================================
     VALIDATE ACCESS DEVELOPMENT ENDPOINT
  ========================================================== */

  function validateAccessAmtUrl(value) {

    let url;

    try {

      url = new URL(value);

    } catch {

      throw accessError(
        "Access AMT URL is invalid.",
        "ACCESS_AMT_URL_INVALID",
        503,
        "AccessAmtConfigurationError"
      );

    }

    const expectedHost = isAccessProduction()

      ? "amt.accessdevelopment.com"

      : "amt-stage.accessdevelopment.com";


    if (
      url.protocol !== "https:" ||
      url.hostname !== expectedHost ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/api/v1/imports"
    ) {

      throw accessError(

        `Access AMT must use the approved ${getAccessEnvironment()} imports endpoint.`,

        "ACCESS_AMT_URL_NOT_ALLOWED",

        503,

        "AccessAmtConfigurationError"

      );

    }

    return url.toString();

  }


  /* ==========================================================
     ORGANIZATION CUSTOMER IDENTIFIER
  ========================================================== */

  function getOrganizationCustomerIdentifier() {

    return (

      getEnv(
        "ACCESS_ORGANIZATION_CUSTOMER_IDENTIFIER"
      ) ||

      getEnv(
        "ACCESS_ORGANIZATION_ID"
      ) ||

      DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER

    );

  }


  /* ==========================================================
     PROGRAM CUSTOMER IDENTIFIER
  ========================================================== */

  function getProgramCustomerIdentifier() {

    return (

      getEnv(
        "ACCESS_PROGRAM_CUSTOMER_IDENTIFIER"
      ) ||

      getEnv(
        "ACCESS_PROGRAM_ID"
      ) ||

      DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER

    );

  }


  /* ==========================================================
     ACCESS AMT CONFIGURATION SUMMARY
  ========================================================== */

  function getAccessAmtConfiguration() {

    const environment =
      getAccessEnvironment();

    return {

      enabled:
        isAccessAmtEnabled(),

      environment,

      production:
        environment === "production",

      stage:
        environment === "stage",

      baseUrl:
        getAccessAmtBaseUrl(),

      endpointPath:
        getAccessAmtEndpointPath(),

      url:
        getAccessAmtUrl(),

      organizationCustomerIdentifier:
        getOrganizationCustomerIdentifier(),

      programCustomerIdentifier:
        getProgramCustomerIdentifier(),

      tokenConfigured:
        hasAccessAmtToken(),

      tokenPreview: "",

      timeoutMs:
        DEFAULT_TIMEOUT_MS,

    };

  }


  /* ==========================================================
     PRODUCTION CONFIGURATION PROTECTION

     Production Access AMT must match the same organization
     and program used for CVT single sign-on.
  ========================================================== */

  function checkProduction() {

    if (!isAccessProduction()) {
      return;
    }

    const deployment =
      getEnv("VERCEL_ENV");

    if (

      (
        deployment &&
        deployment !== "production"
      ) ||

      getOrganizationCustomerIdentifier() !==
        DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER ||

      getProgramCustomerIdentifier() !==
        DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER

    ) {

      throw accessError(

        "Verify the production deployment, OCID and PCID.",

        "ACCESS_AMT_PRODUCTION_CONFIG_INVALID",

        503,

        "AccessAmtConfigurationError"

      );

    }

  }


  /* ==========================================================
     MEMBER IDENTIFIER VALIDATION

     Must remain compatible with api/access/sso.js.
  ========================================================== */

  function validId(id) {

    return (

      typeof id === "string" &&

      id.length > 0 &&

      id.length <= MAX_MEMBER_IDENTIFIER_LENGTH &&

      ![".", ".."].includes(id) &&

      !/[\s\x00-\x1f\x7f]/.test(id)

    );

  }


  /* ==========================================================
     VALIDATE COMPLETE AMT CONFIGURATION
  ========================================================== */

  function validateAccessAmtConfiguration() {

    const configuration =
      getAccessAmtConfiguration();

    const missing = [];

    const errors = [];


    if (!configuration.tokenConfigured) {

      missing.push(
        "ACCESS_AMT_API_TOKEN"
      );

    }


    if (
      !configuration.organizationCustomerIdentifier
    ) {

      missing.push(
        "ACCESS_ORGANIZATION_CUSTOMER_IDENTIFIER"
      );

    }


    if (
      !configuration.programCustomerIdentifier
    ) {

      missing.push(
        "ACCESS_PROGRAM_CUSTOMER_IDENTIFIER"
      );

    }


    try {

      checkProduction();

      validateAccessAmtUrl(
        configuration.url
      );

    } catch (error) {

      errors.push(error.message);

    }


    return {

      valid:

        missing.length === 0 &&

        errors.length === 0,

      enabled:
        configuration.enabled,

      environment:
        configuration.environment,

      missing,

      errors,

      configuration,

    };

  }


  /* ==========================================================
     SAFE CONFIGURATION LOGGING
  ========================================================== */

  function logAccessAmtConfiguration() {

    const configuration =
      getAccessAmtConfiguration();

    console.log(

      "Card Leo Access AMT configuration:",

      {

        environment:
          configuration.environment,

        enabled:
          configuration.enabled,

        tokenConfigured:
          configuration.tokenConfigured,

      }

    );

    return configuration;

  }


  /* ==========================================================
     MEMBER NAME NORMALIZATION
  ========================================================== */

  function getMemberNameParts(member = {}) {

    let firstName = normalizeString(

      member.first_name ||

      member.firstName ||

      member.given_name ||

      member.givenName

    );


    let lastName = normalizeString(

      member.last_name ||

      member.lastName ||

      member.family_name ||

      member.familyName

    );


    const fullName = normalizeString(

      member.full_name ||

      member.fullName ||

      member.name

    );


    if (
      (!firstName || !lastName) &&
      fullName
    ) {

      const parts = fullName
        .split(/\s+/)
        .filter(Boolean);

      firstName ||= parts[0] || "";

      lastName ||= parts.slice(1).join(" ");

    }


    return {

      firstName:

        firstName ||

        getMemberEmail(member).split("@")[0] ||

        "Card",

      lastName:

        lastName || "Member",

    };

  }


  /* ==========================================================
     BUILD MEMBER CUSTOMER IDENTIFIER

     Preserve existing saved identifiers exactly.

     New identifiers use the immutable Card Leo signup ID.

     Example:

     CLR + signup UUID without hyphens

     Do not uppercase or lowercase the generated MCID.
  ========================================================== */

  function buildMemberCustomerIdentifier(
    member = {}
  ) {

    const identifiers = [

      member?.member_customer_identifier,

      member?.memberCustomerIdentifier,

      member?.access_member_identifier,

      member?.accessMemberIdentifier,

    ]

      .map(normalizeString)

      .filter(Boolean);


    if (new Set(identifiers).size > 1) {

      throw accessError(

        "Conflicting Access member customer identifiers. Reconcile the saved member record before syncing.",

        "ACCESS_AMT_MEMBER_IDENTIFIER_MISMATCH",

        409,

        "AccessMemberValidationError"

      );

    }


    const existing =
      identifiers[0] || "";


    const key = normalizeString(

      member.access_member_key ||

      member.accessMemberKey

    );


    if (key && key !== existing) {

      throw accessError(

        "Reconcile the saved Access member key before syncing.",

        "ACCESS_AMT_MEMBER_IDENTIFIER_MISMATCH",

        409,

        "AccessMemberValidationError"

      );

    }


    if (existing && !validId(existing)) {

      throw accessError(

        "Invalid saved Access identifier.",

        "ACCESS_MEMBER_IDENTIFIER_INVALID",

        400,

        "AccessMemberValidationError"

      );

    }


    if (existing) {

      return existing;

    }


    const memberId = onlyAlphaNumeric(

      member?.id ||

      member?.member_id ||

      member?.memberId ||

      member?.signup_id ||

      member?.signupId

    );


    if (memberId) {

      const identifier =
        `CLR${memberId}`;


      if (
        identifier.length >
        MAX_MEMBER_IDENTIFIER_LENGTH
      ) {

        throw accessError(

          "Card Leo member ID exceeds the Access identifier length limit.",

          "ACCESS_MEMBER_IDENTIFIER_TOO_LONG",

          400,

          "AccessMemberValidationError"

        );

      }

      return identifier;

    }


    /* Legacy compatibility */

    const email = getMemberEmail(member);

    if (!isValidEmail(email)) {

      return "";

    }


    const legacyIdentifier =
      `CLR${onlyAlphaNumeric(email)}`;


    if (
      legacyIdentifier.length >
      MAX_MEMBER_IDENTIFIER_LENGTH
    ) {

      throw accessError(

        "Legacy member identifier is too long. Supply the immutable Card Leo member ID.",

        "ACCESS_MEMBER_IDENTIFIER_TOO_LONG",

        400,

        "AccessMemberValidationError"

      );

    }


    return legacyIdentifier;

  }


  /* ==========================================================
     ACCESS MEMBER STATUS
  ========================================================== */

  function normalizeAccessMemberStatus(value) {

    const status = normalizeStatus(value);

    if (!status) {

      return OPEN_STATUS;

    }


    if (
      status === OPEN_STATUS ||
      status === SUSPEND_STATUS
    ) {

      return status;

    }


    throw accessError(

      "Access member status must be OPEN or SUSPEND.",

      "ACCESS_MEMBER_STATUS_INVALID",

      400,

      "AccessMemberValidationError"

    );

  }


  /* ==========================================================
     BUILD ACCESS MEMBER PAYLOAD
  ========================================================== */

  function buildAccessAmtMemberPayload(

    member = {},

    memberStatus = OPEN_STATUS

  ) {

    if (!isObject(member)) {

      throw accessError(

        "A Card Leo member object is required.",

        "ACCESS_MEMBER_REQUIRED",

        400,

        "AccessMemberValidationError"

      );

    }


    const organizationCustomerIdentifier =
      getOrganizationCustomerIdentifier();


    const programCustomerIdentifier =
      getProgramCustomerIdentifier();


    if (!organizationCustomerIdentifier) {

      throw accessError(

        "Access organization identifier is not configured.",

        "ACCESS_ORGANIZATION_IDENTIFIER_REQUIRED",

        503,

        "AccessMemberValidationError"

      );

    }


    if (!programCustomerIdentifier) {

      throw accessError(

        "Access program identifier is not configured.",

        "ACCESS_PROGRAM_IDENTIFIER_REQUIRED",

        503,

        "AccessMemberValidationError"

      );

    }


    const email = getMemberEmail(member);


    if (!isValidEmail(email)) {

      throw accessError(

        "A valid member email is required for Access AMT sync.",

        "ACCESS_MEMBER_EMAIL_REQUIRED",

        400,

        "AccessMemberValidationError"

      );

    }


    const memberCustomerIdentifier =
      buildMemberCustomerIdentifier(member);


    if (

      !memberCustomerIdentifier ||

      memberCustomerIdentifier.length >
        MAX_MEMBER_IDENTIFIER_LENGTH

    ) {

      throw accessError(

        "A permanent Access member identifier of at most 64 characters is required.",

        "ACCESS_MEMBER_IDENTIFIER_INVALID",

        400,

        "AccessMemberValidationError"

      );

    }


    const {

      firstName,

      lastName,

    } = getMemberNameParts(member);


    return {

      organization_customer_identifier:
        organizationCustomerIdentifier,

      program_customer_identifier:
        programCustomerIdentifier,

      member_customer_identifier:
        memberCustomerIdentifier,

      member_status:
        normalizeAccessMemberStatus(memberStatus),

      first_name:
        firstName,

      last_name:
        lastName,

      email_address:
        email,

    };

  }


  /* ==========================================================
     BUILD ACCESS IMPORT PAYLOAD
  ========================================================== */

  function buildAccessAmtImportPayload(

    member = {},

    memberStatus = OPEN_STATUS

  ) {

    return {

      import: {

        members: [

          buildAccessAmtMemberPayload(

            member,

            memberStatus

          ),

        ],

      },

    };

  }


  /* ==========================================================
     VALIDATE ACCESS MEMBER
  ========================================================== */

  function validateAccessMember(

    member = {},

    memberStatus = OPEN_STATUS

  ) {

    try {

      const payload =
        buildAccessAmtMemberPayload(

          member,

          memberStatus

        );


      return {

        valid: true,

        errors: [],

        memberCustomerIdentifier:
          payload.member_customer_identifier,

        memberStatus:
          payload.member_status,

        payload,

      };

    } catch (error) {

      return {

        valid: false,

        errors: [

          error?.message ||
          "Access member validation failed.",

        ],

        code:

          error?.code ||
          "ACCESS_MEMBER_VALIDATION_FAILED",

        memberCustomerIdentifier: "",

        memberStatus:
          normalizeStatus(memberStatus),

        payload: null,

      };

    }

  }


  /* ==========================================================
     ACCESS DEVELOPMENT AUTHENTICATION

     Confirmed AMT authentication format.

     Access-Token header.
  ========================================================== */

  function getAuthHeaders(token) {

    const cleanToken =
      normalizeString(token);


    if (!cleanToken) {

      throw accessError(

        "Missing Access AMT token. Configure ACCESS_AMT_API_TOKEN.",

        "ACCESS_AMT_TOKEN_MISSING",

        503,

        "AccessAmtConfigurationError"

      );

    }


    return {

      "Content-Type": "application/json",

      Accept: "application/json",

      "Access-Token": cleanToken,

    };

  }


  /* ==========================================================
     CREDENTIAL REDACTION
  ========================================================== */

  function redactCredentials(value, token) {

    const secrets = [

      normalizeString(token),

      getAccessAmtToken(),

    ].filter(Boolean);


    function redactString(text) {

      let result = text;

      for (const secret of secrets) {

        result = result
          .split(secret)
          .join("[REDACTED]");

      }

      return result;

    }


    function walk(item) {

      if (typeof item === "string") {

        return redactString(item);

      }


      if (Array.isArray(item)) {

        return item.map(walk);

      }


      if (isObject(item)) {

        const result = {};


        for (
          const [key, child]
          of Object.entries(item)
        ) {

          const sensitive =
            /token|authorization|secret|password|api[-_]?key/i
              .test(key);


          Object.defineProperty(result, key, {

            value: sensitive

              ? "[REDACTED]"

              : walk(child),

            enumerable: true,

            configurable: true,

            writable: true,

          });

        }

        return result;

      }

      return item;

    }


    return walk(value);

  }


  /* ==========================================================
     PARSE PROVIDER RESPONSE
  ========================================================== */

  async function parseAccessResponse(
    response,
    token
  ) {

    const text = await response.text();


    if (!text.trim()) {

      return {};

    }


    try {

      return redactCredentials(

        JSON.parse(text),

        token

      );

    } catch {

      return {

        raw: redactCredentials(

          text.slice(0, 2000),

          token

        ),

      };

    }

  }


  /* ==========================================================
     ACCESS ERROR MESSAGE
  ========================================================== */

  function getAccessErrorMessage(data, status) {

    if (typeof data?.message === "string") {

      return data.message;

    }


    if (typeof data?.error === "string") {

      return data.error;

    }


    if (
      typeof data?.error?.message === "string"
    ) {

      return data.error.message;

    }


    if (
      Array.isArray(data?.errors) &&
      data.errors.length
    ) {

      const first = data.errors[0];


      if (typeof first === "string") {

        return first;

      }


      if (typeof first?.message === "string") {

        return first.message;

      }

    }


    return `Access AMT request failed with status ${status}.`;

  }


  /* ==========================================================
     SANITIZE ACCESS REQUEST
  ========================================================== */

  function sanitizeAccessRequestPayload(payload) {

    const members = Array.isArray(
      payload?.import?.members
    )

      ? payload.import.members

      : [];


    return {

      import: {

        members: members.map(member => ({

          organization_customer_identifier:

            member.organization_customer_identifier ||
            null,

          program_customer_identifier:

            member.program_customer_identifier ||
            null,

          member_customer_identifier:

            member.member_customer_identifier ||
            null,

          member_status:

            member.member_status ||
            null,

        })),

      },

    };

  }


  /* ==========================================================
     VALIDATE IMPORT PAYLOAD
  ========================================================== */

  function validateImportPayload(payload) {

    const members =
      payload?.import?.members;


    if (

      !isObject(payload) ||

      !Array.isArray(members) ||

      members.length === 0

    ) {

      throw accessError(

        "Access AMT payload must contain import.members.",

        "ACCESS_AMT_PAYLOAD_REQUIRED",

        400,

        "AccessAmtValidationError"

      );

    }


    for (const member of members) {

      if (

        !isObject(member) ||

        !normalizeString(
          member.organization_customer_identifier
        ) ||

        !normalizeString(
          member.program_customer_identifier
        ) ||

        !normalizeString(
          member.member_customer_identifier
        ) ||

        normalizeString(
          member.member_customer_identifier
        ).length > MAX_MEMBER_IDENTIFIER_LENGTH ||

        !isValidEmail(
          member.email_address
        ) ||

        ![
          OPEN_STATUS,
          SUSPEND_STATUS,
        ].includes(member.member_status)

      ) {

        throw accessError(

          "Access AMT payload contains an invalid member.",

          "ACCESS_AMT_MEMBER_PAYLOAD_INVALID",

          400,

          "AccessAmtValidationError"

        );

      }

    }

  }


  /* ==========================================================
     DETECT PROVIDER ERRORS
  ========================================================== */

  function hasProviderErrors(value) {

    if (Array.isArray(value)) {

      return value.some(hasProviderErrors);

    }


    if (!isObject(value)) {

      return false;

    }


    const hasContent = item =>

      Array.isArray(item)

        ? item.length > 0

        : isObject(item)

          ? Object.keys(item).length > 0

          : Boolean(item);


    const status =
      normalizeLowerStatus(value.status);


    if (

      value.success === false ||

      value.ok === false ||

      hasContent(value.error) ||

      hasContent(value.errors) ||

      [

        "failed",

        "error",

        "rejected",

        "invalid",

      ].includes(status)

    ) {

      return true;

    }


    return Object.values(value)
      .some(hasProviderErrors);

  }


  /* ==========================================================
     DETECT PENDING IMPORTS
  ========================================================== */

  function isProviderPending(value) {

    if (Array.isArray(value)) {

      return value.some(isProviderPending);

    }


    if (!isObject(value)) {

      return false;

    }


    const status =
      normalizeLowerStatus(value.status);


    if (

      value.pending === true ||

      [

        "accepted",

        "queued",

        "pending",

        "processing",

        "in_progress",

      ].includes(status)

    ) {

      return true;

    }


    return Object.values(value)
      .some(isProviderPending);

  }


  /* ==========================================================
     EXTRACT PROVIDER MEMBER RECORDS
  ========================================================== */

  function getProviderMemberRecords(value) {

    if (Array.isArray(value)) {

      return value.flatMap(
        getProviderMemberRecords
      );

    }


    if (!isObject(value)) {

      return [];

    }


    const records = [];


    if (

      normalizeString(
        value.member_customer_identifier
      ) &&

      normalizeStatus(
        value.member_status
      )

    ) {

      records.push(value);

    }


    for (const key of [

      "member",

      "members",

      "data",

      "result",

      "results",

    ]) {

      records.push(

        ...getProviderMemberRecords(
          value[key]
        )

      );

    }


    return records;

  }


  /* ==========================================================
     PROVIDER MEMBER KEY
  ========================================================== */

  function getProviderMemberKey(record) {

    const key = record?.member_key;


    return (

      typeof key === "string" ||

      typeof key === "number"

    )

      ? normalizeString(key)

      : "";

  }


  /* ==========================================================
     CONFIRM PROVIDER MEMBERS
  ========================================================== */

  function getConfirmedProviderMembers(

    data,

    requestedMembers

  ) {

    const records =
      getProviderMemberRecords(data);


    const confirmed = [];


    for (const requested of requestedMembers) {

      const identifier = normalizeString(

        requested.member_customer_identifier

      );


      const matches = records.filter(

        record =>

          normalizeString(
            record.member_customer_identifier
          ) === identifier

      );


      if (

        matches.some(

          record =>

            normalizeStatus(
              record.member_status
            ) !== requested.member_status ||

            (

              record.organization_customer_identifier &&

              normalizeString(
                record.organization_customer_identifier
              ) !==

              normalizeString(
                requested.organization_customer_identifier
              )

            ) ||

            (

              record.program_customer_identifier &&

              normalizeString(
                record.program_customer_identifier
              ) !==

              normalizeString(
                requested.program_customer_identifier
              )

            )

        )

      ) {

        throw accessError(

          "Access returned a different member status or program than requested.",

          "ACCESS_AMT_MEMBER_MISMATCH",

          502

        );

      }


      if (!matches.length) {

        continue;

      }


      const keys = [

        ...new Set(

          matches

            .map(getProviderMemberKey)

            .filter(Boolean)

        ),

      ];


      if (keys.length > 1) {

        throw accessError(

          "Access returned conflicting member keys.",

          "ACCESS_AMT_MEMBER_KEY_MISMATCH",

          502

        );

      }


      if (keys[0] && keys[0] !== identifier) {

        throw accessError(

          "Access member key does not match the member customer identifier.",

          "ACCESS_AMT_MEMBER_KEY_MISMATCH",

          502

        );

      }


      confirmed.push({

        member_customer_identifier:
          identifier,

        member_status:
          requested.member_status,

        member_key:
          identifier,

      });

    }


    return confirmed;

  }


  /* ==========================================================
     SAFE PROVIDER DIAGNOSTICS
  ========================================================== */

  function logAmtResponseSummary(
    httpStatus,
    data
  ) {

    if (

      !normalizeBoolean(
        getEnv("ACCESS_AMT_DIAGNOSTICS")
      )

    ) {

      return;

    }


    const knownFields = [

      "data",

      "result",

      "results",

      "member",

      "members",

      "import",

      "imports",

      "status",

      "success",

      "ok",

      "error",

      "errors",

      "raw",

    ];


    const object =
      isObject(data) ? data : {};


    const status =
      normalizeLowerStatus(object.status);


    const knownStatuses = [

      "accepted",

      "queued",

      "pending",

      "processing",

      "in_progress",

      "complete",

      "completed",

      "success",

      "failed",

      "error",

      "rejected",

    ];


    console.info(

      "ACCESS_AMT_RESPONSE_SUMMARY",

      {

        httpStatus,

        bodyType:

          Array.isArray(data)

            ? "array"

            : typeof data,

        fieldsPresent:

          knownFields.filter(

            key => Object.hasOwn(object, key)

          ),

        status:

          knownStatuses.includes(status)

            ? status

            : "unrecognized_or_absent",

        memberRecordCount:

          getProviderMemberRecords(data).length,

        pendingIndicator:

          isProviderPending(data),

        explicitErrors:

          hasProviderErrors(data),

      }

    );

  }


  /* ==========================================================
     POST TO ACCESS DEVELOPMENT AMT
  ========================================================== */

  async function postToAccessAmt(

    payload,

    options = {}

  ) {

    options = isObject(options)
      ? options
      : {};


    if (!isAccessAmtEnabled()) {

      throw accessError(

        "Access AMT is disabled or its token is not configured.",

        "ACCESS_AMT_DISABLED",

        503,

        "AccessAmtConfigurationError"

      );

    }


    /* Validate production organization and program */

    checkProduction();


    /* Validate import structure */

    validateImportPayload(payload);


    /* Reject inconsistent program or member identifiers */

    for (const member of payload.import.members) {

      if (

        !validId(
          member.member_customer_identifier
        ) ||

        normalizeString(
          member.organization_customer_identifier
        ) !== getOrganizationCustomerIdentifier() ||

        normalizeString(
          member.program_customer_identifier
        ) !== getProgramCustomerIdentifier()

      ) {

        throw accessError(

          "Access import identity does not match configuration.",

          "ACCESS_AMT_MEMBER_PAYLOAD_INVALID",

          400

        );

      }

    }


    const token =

      normalizeString(options.token) ||

      getAccessAmtToken();


    const url = validateAccessAmtUrl(

      normalizeString(options.url) ||

      getAccessAmtUrl()

    );


    const headers = getAuthHeaders(token);


    const timeoutMs = Math.min(

      normalizePositiveInteger(

        options.timeoutMs,

        DEFAULT_TIMEOUT_MS

      ),

      60000

    );


    const controller =
      new AbortController();


    const timeout = setTimeout(() => {

      controller.abort();

    }, timeoutMs);


    try {

      const response = await fetchImpl(

        url,

        {

          method: "POST",

          headers,

          body: JSON.stringify(payload),

          signal: controller.signal,

          redirect: "error",

          cache: "no-store",

        }

      );


      const data = await parseAccessResponse(

        response,

        token

      );


      logAmtResponseSummary(

        response.status,

        data

      );


      const explicitlyFailed =
        hasProviderErrors(data);


      if (!response.ok || explicitlyFailed) {

        const message =

          response.status === 401

            ? "Access AMT rejected authentication (HTTP 401). Verify the staging or production credential and provider-required authentication format."

            : getAccessErrorMessage(

                data,

                response.status

              );


        const error = accessError(

          message,

          "ACCESS_AMT_REQUEST_FAILED",

          response.ok ? 502 : response.status

        );


        error.statusText = response.statusText;

        error.url = url;

        error.payload =
          sanitizeAccessRequestPayload(payload);

        error.response = data;


        throw error;

      }


      /* Require actual provider confirmation */

      let confirmedMembers = [];


      if (

        response.status !== 202 &&

        !isProviderPending(data)

      ) {

        try {

          confirmedMembers =
            getConfirmedProviderMembers(

              data,

              payload.import.members

            );

        } catch (error) {

          error.url = url;

          error.payload =
            sanitizeAccessRequestPayload(payload);

          error.response = data;

          throw error;

        }

      }


      const pending =

        confirmedMembers.length !==

        payload.import.members.length;


      return {

        success: true,

        ok: true,

        status: response.status,

        statusText: response.statusText,

        url,

        payload,

        response: data,

        confirmedMembers,

        pending,

      };

    } catch (error) {

      if (controller.signal.aborted) {

        throw accessError(

          `Access AMT request timed out after ${timeoutMs}ms.`,

          "ACCESS_AMT_TIMEOUT",

          504,

          "AccessAmtTimeoutError"

        );

      }


      if (

        typeof error?.code === "string" &&

        error.code.startsWith("ACCESS_")

      ) {

        throw error;

      }


      throw accessError(

        "Access AMT could not be reached or its response could not be read.",

        "ACCESS_AMT_NETWORK_ERROR",

        502

      );

    } finally {

      clearTimeout(timeout);

    }

  }


  /* ==========================================================
     SUBMIT ACCESS MEMBER
  ========================================================== */

  async function submitAccessMember(

    member,

    memberStatus,

    options

  ) {

    const payload =
      buildAccessAmtImportPayload(

        member,

        memberStatus

      );


    let result;


    try {

      result = await postToAccessAmt(

        payload,

        options

      );

    } catch (error) {

      if (

        verifiedStates.has(member) &&

        isObject(error)

      ) {

        verifiedFailures.set(error, member);

      }

      throw error;

    }


    const submittedMember =
      payload.import.members[0];


    const confirmedMember =
      result.confirmedMembers.find(

        record =>

          record.member_customer_identifier ===

          submittedMember.member_customer_identifier

      );


    const submission = {

      ...result,

      access_member_identifier:

        submittedMember.member_customer_identifier,


      ...(confirmedMember?.member_key

        ? {

            access_member_key:

              confirmedMember.member_key,

          }

        : {}),


      access_member_status:

        memberStatus,


      access_perks_ready:

        memberStatus === OPEN_STATUS &&

        !result.pending,


      access_payload:

        payload,


      access_response:

        result.response,

    };


    if (verifiedStates.has(member)) {

      verifiedResults.set(

        submission,

        member

      );

    }


    return submission;

  }


  /* ==========================================================
     OPEN ACTIVE MEMBER
  ========================================================== */

  async function syncMemberToAccessAmt(

    member = {},

    options = {}

  ) {

    const state =
      await getVerifiedAccessMemberState(member);


    if (state.desiredStatus !== OPEN_STATUS) {

      throw accessError(

        "This membership is not currently eligible for Access benefits.",

        "ACCESS_MEMBERSHIP_NOT_ELIGIBLE",

        403

      );

    }


    return submitAccessMember(

      state.member,

      OPEN_STATUS,

      options

    );

  }


  /* ==========================================================
     SUSPEND ACCESS MEMBER

     For trusted server-side suspension workflows.
  ========================================================== */

  async function suspendMemberInAccessAmt(

    member = {},

    options = {}

  ) {

    return submitAccessMember(

      member,

      SUSPEND_STATUS,

      options

    );

  }


  async function createAccessMember(

    member = {},

    options = {}

  ) {

    return syncMemberToAccessAmt(
      member,
      options
    );

  }


  async function updateAccessMember(

    member = {},

    options = {}

  ) {

    return syncMemberToAccessAmt(
      member,
      options
    );

  }


  async function openAccessMember(

    member = {},

    options = {}

  ) {

    return syncMemberToAccessAmt(
      member,
      options
    );

  }


  async function suspendAccessMember(

    member = {},

    options = {}

  ) {

    return suspendMemberInAccessAmt(
      member,
      options
    );

  }


  /* ==========================================================
     VERIFIED CARD LEO MEMBERSHIP ELIGIBILITY

     Supports:
     - Active regular memberships
     - Verified lifetime Founder memberships
     - Membership restrictions
     - Membership suspension
  ========================================================== */

  async function getVerifiedAccessMemberState(
    member = {}
  ) {

    const memberId = normalizeString(

      member?.id ||

      member?.member_id ||

      member?.memberId ||

      member?.signup_id ||

      member?.signupId

    );


    if (

      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(memberId)

    ) {

      throw accessError(

        "An immutable Card Leo signup ID is required.",

        "ACCESS_SIGNUP_ID_REQUIRED",

        400,

        "AccessMemberValidationError"

      );

    }


    let context;


    try {

      context =
        await getMemberEntitlements(memberId);

    } catch {

      throw accessError(

        "Unable to verify Access membership eligibility right now.",

        "ACCESS_ELIGIBILITY_UNAVAILABLE",

        503

      );

    }


    const e = context?.entitlements;


    if (

      !context?.member ||

      normalizeString(context.member.id)
        .toLowerCase() !== memberId.toLowerCase() ||

      !e ||

      !["regular", "founder"]
        .includes(e.membershipType) ||

      typeof e.canUseBenefits !== "boolean" ||

      typeof e.membershipActive !== "boolean" ||

      typeof e.canAccessPortal !== "boolean" ||

      typeof e.isLifetimeFounder !== "boolean"

    ) {

      throw accessError(

        "Unable to verify Access membership eligibility right now.",

        "ACCESS_ELIGIBILITY_UNAVAILABLE",

        503

      );

    }


    const active =

      e.canAccessPortal &&

      e.membershipActive &&

      e.canUseBenefits &&

      (

        e.membershipType !== "founder" ||

        e.isLifetimeFounder

      );


    const canonical = Object.freeze({

      ...context.member,

    });


    const desiredStatus = active

      ? OPEN_STATUS

      : SUSPEND_STATUS;


    verifiedStates.set(

      canonical,

      desiredStatus

    );


    return Object.freeze({

      member: canonical,

      entitlements: Object.freeze({

        ...e,

      }),

      desiredStatus,

    });

  }


  /* ==========================================================
     CARD LEO MEMBER STATUS HELPERS
  ========================================================== */

  function getCardLeoMemberStatuses(
    member = {}
  ) {

    return {

      status:

        normalizeLowerStatus(
          member.status
        ),


      paymentStatus:

        normalizeLowerStatus(

          member.payment_status ||

          member.paymentStatus

        ),


      membershipStatus:

        normalizeLowerStatus(

          member.membership_status ||

          member.membershipStatus

        ),


      approvalStatus:

        normalizeLowerStatus(

          member.approval_status ||

          member.approvalStatus

        ),

    };

  }


  /* ==========================================================
     ACTIVE MEMBER CHECK
  ========================================================== */

  function isAccessActiveMember(
    member = {}
  ) {

    if (

      isObject(member) &&

      verifiedStates.has(member)

    ) {

      return (

        verifiedStates.get(member) === OPEN_STATUS

      );

    }


    if (!isObject(member)) {

      return false;

    }


    const {

      status,

      paymentStatus,

      membershipStatus,

      approvalStatus,

    } = getCardLeoMemberStatuses(member);


    const accountStatuses = [

      status,

      membershipStatus,

      approvalStatus,

    ];


    if (

      [

        ...accountStatuses,

        paymentStatus,

      ].some(

        value =>

          BLOCKED_STATUSES.has(value) ||

          UNPAID_STATUSES.has(value)

      )

    ) {

      return false;

    }


    if (!ACTIVE_STATUSES.has(paymentStatus)) {

      return false;

    }


    return accountStatuses.some(

      value =>
        ACTIVE_STATUSES.has(value)

    );

  }


  /* ==========================================================
     DESIRED ACCESS MEMBER STATUS
  ========================================================== */

  function getDesiredAccessMemberStatus(
    member = {}
  ) {

    return isAccessActiveMember(member)

      ? OPEN_STATUS

      : SUSPEND_STATUS;

  }


  /* ==========================================================
     DETERMINE WHETHER SYNCHRONIZATION IS NEEDED
  ========================================================== */

  function shouldSyncMemberAccessState(
    member = {}
  ) {

    if (!isObject(member)) {

      return true;

    }


    const identifier = normalizeString(

      member.access_member_identifier ||

      member.accessMemberIdentifier ||

      member.member_customer_identifier ||

      member.memberCustomerIdentifier

    );


    const currentStatus = normalizeStatus(

      member.access_member_status ||

      member.accessMemberStatus

    );


    if (

      !identifier ||

      normalizeString(
        member.access_sync_error
      ) ||

      ![
        OPEN_STATUS,
        SUSPEND_STATUS,
      ].includes(currentStatus)

    ) {

      return true;

    }


    return (

      getDesiredAccessMemberStatus(member) !==

      currentStatus

    );

  }


  /* ==========================================================
     SYNC VERIFIED MEMBERSHIP STATE
  ========================================================== */

  async function syncMemberAccessState(

    member = {},

    options = {}

  ) {

    const state =
      await getVerifiedAccessMemberState(member);


    return submitAccessMember(

      state.member,

      state.desiredStatus,

      options

    );

  }


  /* ==========================================================
     VERIFY SUCCESSFUL SYNCHRONIZATION
  ========================================================== */

  function isAccessSyncSuccessful(result) {

    return Boolean(

      result &&

      result.success === true &&

      result.ok === true &&

      result.pending !== true &&

      Array.isArray(
        result.confirmedMembers
      ) &&

      result.confirmedMembers.length > 0

    );

  }


  /* ==========================================================
     EXTRACT ACCESS SYNC STATUS
  ========================================================== */

  function getAccessSyncStatus(result) {

    if (!isObject(result)) {

      return "";

    }


    const candidates = [

      result.access_member_status,

      result.member_status,

      result.payload
        ?.import
        ?.members?.[0]
        ?.member_status,

      result.access_payload
        ?.import
        ?.members?.[0]
        ?.member_status,

      result.status,

    ];


    for (const value of candidates) {

      const status = normalizeStatus(value);

      if (

        status === OPEN_STATUS ||

        status === SUSPEND_STATUS

      ) {

        return status;

      }

    }


    return "";

  }


  /* ==========================================================
     EXTRACT ACCESS MEMBER IDENTIFIER
  ========================================================== */

  function getAccessMemberIdentifierFromResult(
    result
  ) {

    if (!isObject(result)) {

      return "";

    }


    return normalizeString(

      result.access_member_identifier ||

      result.member_customer_identifier ||

      result.memberCustomerIdentifier ||

      result.payload
        ?.import
        ?.members?.[0]
        ?.member_customer_identifier ||

      result.access_payload
        ?.import
        ?.members?.[0]
        ?.member_customer_identifier

    );

  }


  /* ==========================================================
     BUILD CONFIRMED MEMBER SNAPSHOT

     Only confirmed provider records are eligible for
     access_perks_ready = true.
  ========================================================== */

  function buildAccessMemberSnapshot(

    member = {},

    result = null

  ) {

    if (!isAccessSyncSuccessful(result)) {

      throw accessError(

        result?.pending

          ? "Access returned a successful HTTP response; member provisioning confirmation is still pending."

          : "A completed Access AMT result is required for a success snapshot.",

        result?.pending

          ? "ACCESS_AMT_IMPORT_PENDING"

          : "ACCESS_AMT_RESULT_REQUIRED",

        result?.pending ? 202 : 400

      );

    }


    const canonical =
      verifiedResults.get(result);


    if (canonical) {

      const requestedId = normalizeString(

        member?.id ||

        member?.member_id ||

        member?.memberId ||

        member?.signup_id ||

        member?.signupId

      );


      if (

        requestedId &&

        requestedId.toLowerCase() !==
          canonical.id.toLowerCase()

      ) {

        throw accessError(

          "Access sync result belongs to a different member.",

          "ACCESS_AMT_MEMBER_MISMATCH",

          502

        );

      }


      member = canonical;

    }


    const identifier =

      getAccessMemberIdentifierFromResult(result) ||

      buildMemberCustomerIdentifier(member);


    const status =
      getAccessSyncStatus(result);


    const expectedIdentifier =
      buildMemberCustomerIdentifier(member);


    if (

      expectedIdentifier &&

      identifier !== expectedIdentifier

    ) {

      throw accessError(

        "Access sync result belongs to a different member.",

        "ACCESS_AMT_MEMBER_MISMATCH",

        502

      );

    }


    const confirmedMember =
      result.confirmedMembers.find(

        record =>

          record.member_customer_identifier ===
            identifier &&

          record.member_status === status

      );


    if (

      !identifier ||

      !status ||

      !confirmedMember

    ) {

      throw accessError(

        "Access sync result is missing confirmed member identity or status.",

        "ACCESS_AMT_RESULT_INVALID",

        502

      );

    }


    const syncedAt =
      new Date().toISOString();


    return {

      access_member_identifier:
        identifier,

      access_member_key:
        identifier,

      access_member_status:
        status,

      access_perks_ready:
        status === OPEN_STATUS,

      access_synced_at:
        syncedAt,

      access_suspended_at:

        status === SUSPEND_STATUS

          ? syncedAt

          : null,

      access_sync_error:
        null,

      access_last_payload:

        result.access_payload ||

        result.payload ||

        null,

      access_last_response:

        redactCredentials(

          result.access_response ||

          result.response ||

          null

        ),

    };

  }


  /* ==========================================================
     BUILD FAILED OR PENDING MEMBER SNAPSHOT
  ========================================================== */

  function buildAccessFailureSnapshot(

    member = {},

    error = null

  ) {

    const canonical = isObject(error)

      ? verifiedFailures.get(error)

      : null;


    if (canonical) {

      member = canonical;

    }


    let identifier = normalizeString(

      member?.access_member_identifier ||

      member?.accessMemberIdentifier ||

      member?.member_customer_identifier ||

      member?.memberCustomerIdentifier

    );


    if (!identifier) {

      try {

        identifier =
          buildMemberCustomerIdentifier(member);

      } catch {

        identifier = "";

      }

    }


    return {

      access_member_identifier:
        identifier,


      access_member_status:

        error?.code === "ACCESS_AMT_IMPORT_PENDING"

          ? "sync_pending"

          : "sync_failed",


      access_perks_ready:
        false,


      access_sync_error:

        redactCredentials(

          normalizeString(error?.message) ||

          "Access AMT synchronization failed."

        ),


      access_last_payload:

        error?.payload || null,


      access_last_response:

        redactCredentials(
          error?.response || null
        ),

    };

  }


  /* ==========================================================
     SAFE MEMBERSHIP SYNCHRONIZATION
  ========================================================== */

  async function safeSyncMemberAccessState(

    member = {},

    options = {}

  ) {

    try {

      const result =
        await syncMemberAccessState(

          member,

          options

        );


      /* Provider accepted but has not confirmed */

      if (result.pending) {

        const error = accessError(

          "Access returned a successful HTTP response; member provisioning confirmation is still pending.",

          "ACCESS_AMT_IMPORT_PENDING",

          202

        );


        error.payload =
          sanitizeAccessRequestPayload(
            result.payload
          );


        error.response = result.response;


        return {

          success: false,

          pending: true,

          result,


          snapshot:

            buildAccessFailureSnapshot(

              verifiedResults.get(result) ||
                member,

              error

            ),


          error: {

            name: error.name,

            code: error.code,

            status: error.status,

            message: error.message,

          },

        };

      }


      /* Provider confirmed the member */

      return {

        success: true,

        pending: false,

        result,


        snapshot:

          buildAccessMemberSnapshot(

            member,

            result

          ),


        error: null,

      };

    } catch (error) {

      return {

        success: false,

        pending: false,

        result: null,


        snapshot:

          buildAccessFailureSnapshot(

            member,

            error

          ),


        error: {

          name:

            error?.name || "Error",

          code:

            error?.code || "ACCESS_SYNC_FAILED",

          status:

            error?.status || 500,

          message:

            redactCredentials(

              error?.message ||

              "Access synchronization failed."

            ),

        },

      };

    }

  }


  /* ==========================================================
     CONTROLLED TEST MEMBER HELPER
  ========================================================== */

  function buildAccessTestMember({

    id,

    firstName,

    lastName,

    email,

  } = {}) {

    const memberId = normalizeString(id);


    if (!memberId) {

      throw accessError(

        "Supply the controlled test member's immutable Card Leo ID.",

        "ACCESS_TEST_MEMBER_ID_REQUIRED",

        400

      );

    }


    if (!isValidEmail(email)) {

      throw accessError(

        "Supply a valid controlled test member email.",

        "ACCESS_TEST_MEMBER_EMAIL_REQUIRED",

        400

      );

    }


    return {

      id: memberId,

      first_name:

        normalizeString(firstName) || "Card",

      last_name:

        normalizeString(lastName) || "Leo",

      email:

        normalizeEmail(email),

      status: "active",

      payment_status: "paid",

      membership_status: "active",

      approval_status: "approved",

    };

  }


  /* ==========================================================
     SERVICE EXPORTS
  ========================================================== */

  return Object.freeze({

    DEFAULT_STAGE_BASE_URL,

    DEFAULT_PRODUCTION_BASE_URL,

    DEFAULT_AMT_ENDPOINT_PATH,

    DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER,

    DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER,

    DEFAULT_TIMEOUT_MS,

    MAX_MEMBER_IDENTIFIER_LENGTH,

    OPEN_STATUS,

    SUSPEND_STATUS,

    normalizeString,

    getAccessEnvironment,

    isAccessProduction,

    isAccessStage,

    isAccessAmtEnabled,

    getAccessAmtBaseUrl,

    getAccessAmtToken,

    hasAccessAmtToken,

    getOrganizationCustomerIdentifier,

    getProgramCustomerIdentifier,

    getAccessAmtEndpointPath,

    getAccessAmtUrl,

    getAccessAmtConfiguration,

    validateAccessAmtConfiguration,

    logAccessAmtConfiguration,

    buildMemberCustomerIdentifier,

    normalizeAccessMemberStatus,

    buildAccessAmtMemberPayload,

    buildAccessAmtImportPayload,

    validateAccessMember,

    postToAccessAmt,

    syncMemberToAccessAmt,

    suspendMemberInAccessAmt,

    createAccessMember,

    updateAccessMember,

    openAccessMember,

    suspendAccessMember,

    getVerifiedAccessMemberState,

    isAccessActiveMember,

    getDesiredAccessMemberStatus,

    shouldSyncMemberAccessState,

    syncMemberAccessState,

    safeSyncMemberAccessState,

    isAccessSyncSuccessful,

    getAccessSyncStatus,

    getAccessMemberIdentifierFromResult,

    buildAccessMemberSnapshot,

    buildAccessFailureSnapshot,

    buildAccessTestMember,

  });

}


/* ============================================================
   DEFAULT ACCESS AMT SERVICE
============================================================ */

const accessAmt = createAccessAmtService();


/* ============================================================
   NAMED EXPORTS
============================================================ */

export const {

  DEFAULT_STAGE_BASE_URL,

  DEFAULT_PRODUCTION_BASE_URL,

  DEFAULT_AMT_ENDPOINT_PATH,

  DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER,

  DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER,

  DEFAULT_TIMEOUT_MS,

  MAX_MEMBER_IDENTIFIER_LENGTH,

  OPEN_STATUS,

  SUSPEND_STATUS,

  normalizeString,

  getAccessEnvironment,

  isAccessProduction,

  isAccessStage,

  isAccessAmtEnabled,

  getAccessAmtBaseUrl,

  getAccessAmtToken,

  hasAccessAmtToken,

  getOrganizationCustomerIdentifier,

  getProgramCustomerIdentifier,

  getAccessAmtEndpointPath,

  getAccessAmtUrl,

  getAccessAmtConfiguration,

  validateAccessAmtConfiguration,

  logAccessAmtConfiguration,

  buildMemberCustomerIdentifier,

  normalizeAccessMemberStatus,

  buildAccessAmtMemberPayload,

  buildAccessAmtImportPayload,

  validateAccessMember,

  postToAccessAmt,

  syncMemberToAccessAmt,

  suspendMemberInAccessAmt,

  createAccessMember,

  updateAccessMember,

  openAccessMember,

  suspendAccessMember,

  getVerifiedAccessMemberState,

  isAccessActiveMember,

  getDesiredAccessMemberStatus,

  shouldSyncMemberAccessState,

  syncMemberAccessState,

  safeSyncMemberAccessState,

  isAccessSyncSuccessful,

  getAccessSyncStatus,

  getAccessMemberIdentifierFromResult,

  buildAccessMemberSnapshot,

  buildAccessFailureSnapshot,

  buildAccessTestMember,

} = accessAmt;


/* ============================================================
   DEFAULT EXPORT
============================================================ */

export default accessAmt;