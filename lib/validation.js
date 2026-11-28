/**
 * Card Leo Rewards — File 14: shared input validation.
 *
 * Validation does not grant membership, reserve a founder seat,
 * determine a price, verify a payment or authorize a payout.
 *
 * Existing regular signup/password behavior is retained.
 * New options are explicit.
 *
 * Pass only trusted server context for permanent founder-state checks.
 */

import {
  MEMBERSHIP_TYPES,
  US_STATE_CODES,
} from "./program-rules.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const E164_PHONE_REGEX = /^\+?[1-9]\d{7,14}$/;

const LETTERS_ONLY_REGEX =
  /^[\p{L}\p{M}\s'.-]+$/u;

const HAS_LOWER_REGEX = /[a-z]/;
const HAS_UPPER_REGEX = /[A-Z]/;
const HAS_NUMBER_REGEX = /\d/;
const HAS_SPECIAL_REGEX = /[^A-Za-z0-9]/;

const STATE_NAMES = Object.freeze({
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
});

/* ==========================================================================
   BASIC HELPERS
============================================================================ */

function clean(value) {
  if (
    value === null ||
    value === undefined
  ) {
    return "";
  }

  return String(value).trim();
}

function onlyDigits(value) {
  return clean(value).replace(/\D/g, "");
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function pickFirst(
  payload = {},
  keys = [],
  fallback = ""
) {
  for (const key of keys) {
    if (
      payload?.[key] !== undefined &&
      payload?.[key] !== null
    ) {
      const value = payload[key];

      if (typeof value === "string") {
        const trimmed = value.trim();

        if (trimmed) {
          return trimmed;
        }
      } else if (value !== "") {
        return value;
      }
    }
  }

  return fallback;
}

function invalidPayload() {
  return {
    valid: false,
    values: {},
    errors: {
      payload:
        "Provide a valid input object.",
    },
  };
}

function consentAccepted(value) {
  return (
    value === true ||
    value === 1 ||
    (
      typeof value === "string" &&
      ["true", "1", "yes", "y", "on"].includes(
        value.trim().toLowerCase()
      )
    )
  );
}

/* ==========================================================================
   NORMALIZATION
============================================================================ */

export function normalizeText(
  value,
  fallback = ""
) {
  const normalized = clean(value);

  return normalized || fallback;
}

export function normalizeEmail(value) {
  return clean(value).toLowerCase();
}

export function normalizeBoolean(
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
    clean(value).toLowerCase();

  if (
    ["true", "1", "yes", "y", "on"].includes(
      normalized
    )
  ) {
    return true;
  }

  if (
    ["false", "0", "no", "n", "off"].includes(
      normalized
    )
  ) {
    return false;
  }

  return fallback;
}

export function normalizePhone(value) {
  const raw = clean(value);
  const digits = onlyDigits(value);

  if (!digits) {
    return "";
  }

  if (!/^[+\d\s().-]+$/.test(raw)) {
    return raw;
  }

  if (
    raw.startsWith("+") &&
    E164_PHONE_REGEX.test(raw)
  ) {
    return raw;
  }

  if (digits.length === 10) {
    return `+1${digits}`;
  }

  if (
    digits.length === 11 &&
    digits.startsWith("1")
  ) {
    return `+${digits}`;
  }

  if (
    digits.length >= 8 &&
    digits.length <= 15
  ) {
    return `+${digits}`;
  }

  return raw;
}

export function normalizeName(value) {
  return clean(value).replace(
    /\s{2,}/g,
    " "
  );
}

export function normalizeUSState(value) {
  if (typeof value !== "string") {
    return "";
  }

  const cleanState = value
    .trim()
    .replace(/\s+/g, " ");

  const code = cleanState.toUpperCase();

  if (US_STATE_CODES.includes(code)) {
    return code;
  }

  return (
    US_STATE_CODES.find(
      key =>
        STATE_NAMES[key].toLowerCase() ===
        cleanState.toLowerCase()
    ) || ""
  );
}

export function normalizeMembershipType(
  value,
  fallback = MEMBERSHIP_TYPES.REGULAR
) {
  if (
    value == null ||
    value === ""
  ) {
    return fallback;
  }

  if (typeof value !== "string") {
    return "";
  }

  const type = value.trim().toLowerCase();

  return [
    MEMBERSHIP_TYPES.REGULAR,
    MEMBERSHIP_TYPES.FOUNDER,
  ].includes(type)
    ? type
    : "";
}

export function normalizeReferralCode(
  value,
  depth = 0
) {
  if (
    typeof value !== "string" ||
    depth > 3
  ) {
    return "";
  }

  const raw = value.trim();

  if (
    !raw ||
    raw.length > 2048
  ) {
    return "";
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);

      const code = [
        "ref",
        "referral",
        "referral_code",
        "sponsor",
        "code",
      ]
        .map(
          key =>
            url.searchParams.get(key)
        )
        .find(Boolean);

      return code
        ? normalizeReferralCode(
            code,
            depth + 1
          )
        : "";
    } catch {
      return "";
    }
  }

  const code = raw.replace(
    /^(?:ref|referral|referral_code|sponsor|code)=/i,
    ""
  );

  return /^[A-Za-z0-9._@-]{1,100}$/.test(code)
    ? code.toLowerCase()
    : "";
}

/* ==========================================================================
   PRIMITIVE VALIDATORS
============================================================================ */

export function isValidEmail(value) {
  const email = normalizeEmail(value);

  return (
    typeof value === "string" &&
    email.length <= 254 &&
    EMAIL_REGEX.test(email)
  );
}

export function isValidPhone(value) {
  return E164_PHONE_REGEX.test(
    normalizePhone(value)
  );
}

export function isValidName(
  value,
  { min = 2, max = 80 } = {}
) {
  const normalized =
    normalizeName(value);

  if (!normalized) {
    return false;
  }

  if (
    normalized.length < min ||
    normalized.length > max
  ) {
    return false;
  }

  return (
    LETTERS_ONLY_REGEX.test(normalized) &&
    /\p{L}/u.test(normalized)
  );
}

export function isValidUSState(value) {
  return Boolean(
    normalizeUSState(value)
  );
}

export function isStrongPassword(
  value,
  {
    min = 8,
    max = 128,
    requireLower = true,
    requireUpper = true,
    requireNumber = true,
    requireSpecial = false,
  } = {}
) {
  if (typeof value !== "string") {
    return false;
  }

  const password = value;

  if (
    password.length < min ||
    password.length > max
  ) {
    return false;
  }

  if (
    requireLower &&
    !HAS_LOWER_REGEX.test(password)
  ) {
    return false;
  }

  if (
    requireUpper &&
    !HAS_UPPER_REGEX.test(password)
  ) {
    return false;
  }

  if (
    requireNumber &&
    !HAS_NUMBER_REGEX.test(password)
  ) {
    return false;
  }

  if (
    requireSpecial &&
    !HAS_SPECIAL_REGEX.test(password)
  ) {
    return false;
  }

  return true;
}

export function isValidPassword(
  value,
  options = {}
) {
  return isStrongPassword(
    value,
    options
  );
}

/* ==========================================================================
   REQUIRED FIELDS
============================================================================ */

export function validateRequiredFields(
  payload = {},
  fields = []
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  for (const field of fields) {
    const value = payload?.[field];

    if (
      value === undefined ||
      value === null ||
      clean(value) === ""
    ) {
      errors[field] =
        `${field} is required.`;
    }
  }

  return {
    valid:
      Object.keys(errors).length === 0,
    errors,
  };
}

/* ==========================================================================
   LOGIN / PASSWORD RECOVERY
============================================================================ */

export function validateLoginInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const email =
    normalizeEmail(payload.email);

  const password =
    String(payload.password || "");

  if (!email) {
    errors.email =
      "Email is required.";
  } else if (
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  if (!password) {
    errors.password =
      "Password is required.";
  } else if (
    password.length < 8 ||
    password.length > 128 ||
    typeof payload.password !== "string"
  ) {
    errors.password =
      "Password must be between 8 and 128 characters.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      email,
      password,
    },

    errors,
  };
}

export function validateForgotPasswordInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const email =
    normalizeEmail(payload.email);

  if (!email) {
    errors.email =
      "Email is required.";
  } else if (
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      email,
    },

    errors,
  };
}

export function validateResetPasswordInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const token = clean(
    pickFirst(
      payload,
      [
        "token",
        "access_token",
        "code",
        "recovery_token",
      ]
    )
  );

  const password =
    String(payload.password || "");

  const confirmPassword = String(
    payload.confirmPassword ||
    payload.confirm_password ||
    ""
  );

  if (!token) {
    errors.token =
      "Reset token is required.";
  }

  if (!password) {
    errors.password =
      "New password is required.";
  } else if (
    !isStrongPassword(password, {
      min: 8,
      requireLower: true,
      requireUpper: true,
      requireNumber: true,
      requireSpecial: false,
    })
  ) {
    errors.password =
      "Password must be at least 8 characters and include uppercase, lowercase, and a number.";
  }

  if (!confirmPassword) {
    errors.confirmPassword =
      "Please confirm your new password.";
  } else if (
    password !== confirmPassword
  ) {
    errors.confirmPassword =
      "Passwords do not match.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      token,
      password,
      confirmPassword,
    },

    errors,
  };
}

export function validateChangePasswordInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const currentPassword = String(
    payload.currentPassword ||
    payload.current_password ||
    ""
  );

  const newPassword = String(
    payload.newPassword ||
    payload.new_password ||
    ""
  );

  const confirmPassword = String(
    payload.confirmPassword ||
    payload.confirm_password ||
    ""
  );

  if (!currentPassword) {
    errors.currentPassword =
      "Current password is required.";
  }

  if (!newPassword) {
    errors.newPassword =
      "New password is required.";
  } else if (
    !isStrongPassword(newPassword, {
      min: 8,
      requireLower: true,
      requireUpper: true,
      requireNumber: true,
      requireSpecial: false,
    })
  ) {
    errors.newPassword =
      "New password must be at least 8 characters and include uppercase, lowercase, and a number.";
  }

  if (!confirmPassword) {
    errors.confirmPassword =
      "Please confirm your new password.";
  } else if (
    newPassword !== confirmPassword
  ) {
    errors.confirmPassword =
      "Passwords do not match.";
  }

  if (
    currentPassword &&
    newPassword &&
    currentPassword === newPassword
  ) {
    errors.newPassword =
      "New password must be different from your current password.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      currentPassword,
      newPassword,
      confirmPassword,
    },

    errors,
  };
}

/* ==========================================================================
   PROFILE
============================================================================ */

export function validateProfileInput(
  payload = {},
  { founderStateCode = null } = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const firstName = normalizeName(
    pickFirst(
      payload,
      ["firstName", "first_name"]
    )
  );

  const lastName = normalizeName(
    pickFirst(
      payload,
      ["lastName", "last_name"]
    )
  );

  const fullName = normalizeName(
    pickFirst(
      payload,
      ["fullName", "full_name"],
      [firstName, lastName]
        .filter(Boolean)
        .join(" ")
    )
  );

  const email =
    normalizeEmail(payload.email);

  const phone =
    normalizePhone(payload.phone);

  const city =
    clean(payload.city);

  let state =
    clean(payload.state);

  const timezone =
    clean(payload.timezone);

  const language =
    clean(payload.language);

  const theme =
    clean(payload.theme);

  if (!fullName) {
    errors.fullName =
      "Full name is required.";
  } else if (
    !isValidName(
      fullName,
      { min: 2, max: 80 }
    )
  ) {
    errors.fullName =
      "Enter a valid full name.";
  }

  if (
    email &&
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  if (
    phone &&
    !isValidPhone(phone)
  ) {
    errors.phone =
      "Enter a valid phone number.";
  }

  if (
    city &&
    city.length > 80
  ) {
    errors.city =
      "City is too long.";
  }

  if (
    state &&
    state.length > 80
  ) {
    errors.state =
      "State is too long.";
  }

  if (founderStateCode !== null) {
    const permanentState =
      normalizeUSState(
        founderStateCode
      );

    if (!permanentState) {
      errors.state =
        "The saved founder state must be verified before updating this profile.";
    } else if (
      state &&
      normalizeUSState(state) !==
        permanentState
    ) {
      errors.state =
        "A founder's enrollment state cannot be changed.";
    } else {
      state = permanentState;
    }
  }

  if (
    timezone &&
    timezone.length > 80
  ) {
    errors.timezone =
      "Timezone is too long.";
  }

  if (
    language &&
    language.length > 20
  ) {
    errors.language =
      "Language value is too long.";
  }

  if (
    theme &&
    theme.length > 40
  ) {
    errors.theme =
      "Theme value is too long.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      fullName,
      email,
      phone,
      city,
      state,
      timezone,
      language,
      theme,
    },

    errors,
  };
}

/* ==========================================================================
   PORTAL SETTINGS
============================================================================ */

export function validatePortalSettingsInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const timezone =
    clean(payload.timezone);

  const theme =
    clean(payload.theme);

  const language =
    clean(payload.language);

  const preferredContactMethod =
    clean(
      payload.preferredContactMethod
    );

  const marketingEmailOptIn =
    normalizeBoolean(
      payload.marketingEmailOptIn ??
      payload.notifPartners
    );

  const smsOptIn =
    normalizeBoolean(
      payload.smsOptIn ??
      payload.notifSms
    );

  const rewardReminders =
    normalizeBoolean(
      payload.rewardReminders ??
      payload.notifRewards
    );

  const securityAlerts =
    normalizeBoolean(
      payload.securityAlerts ??
      payload.securityLoginAlerts
    );

  const supportNotifications =
    normalizeBoolean(
      payload.supportNotifications ??
      payload.notifAlerts
    );

  const darkMode =
    normalizeBoolean(
      payload.darkMode,
      theme === "luxury-dark"
    );

  const allowedThemes = new Set([
    "luxury-dark",
    "classic-gold",
    "minimal-night",
  ]);

  const allowedLanguages =
    new Set(["en", "es"]);

  const allowedTimezones = new Set([
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
  ]);

  const allowedContactMethods =
    new Set([
      "email",
      "sms",
      "phone",
    ]);

  if (
    timezone &&
    !allowedTimezones.has(timezone)
  ) {
    errors.timezone =
      "Invalid timezone selected.";
  }

  if (
    theme &&
    !allowedThemes.has(theme)
  ) {
    errors.theme =
      "Invalid theme selected.";
  }

  if (
    language &&
    !allowedLanguages.has(language)
  ) {
    errors.language =
      "Invalid language selected.";
  }

  if (
    preferredContactMethod &&
    !allowedContactMethods.has(
      preferredContactMethod
    )
  ) {
    errors.preferredContactMethod =
      "Invalid preferred contact method selected.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      timezone,
      theme,
      language,
      preferredContactMethod,
      marketingEmailOptIn,
      smsOptIn,
      rewardReminders,
      securityAlerts,
      supportNotifications,
      darkMode,
    },

    errors,
  };
}

/* ==========================================================================
   SUPPORT
============================================================================ */

export function validateSupportInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const fullName = normalizeName(
    pickFirst(
      payload,
      [
        "fullName",
        "full_name",
        "name",
      ]
    )
  );

  const email =
    normalizeEmail(payload.email);

  const subject =
    clean(payload.subject);

  const message =
    clean(payload.message);

  const category =
    clean(
      payload.category || "general"
    );

  const priority =
    clean(
      payload.priority || "normal"
    );

  const allowedCategories =
    new Set([
      "general",
      "account",
      "rewards",
      "billing",
      "technical",
      "verification",
      "referral",
      "other",
    ]);

  const allowedPriorities =
    new Set([
      "low",
      "normal",
      "high",
      "urgent",
    ]);

  if (!fullName) {
    errors.fullName =
      "Full name is required.";
  } else if (
    !isValidName(
      fullName,
      { min: 2, max: 80 }
    )
  ) {
    errors.fullName =
      "Enter a valid full name.";
  }

  if (!email) {
    errors.email =
      "Email is required.";
  } else if (
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  if (!subject) {
    errors.subject =
      "Subject is required.";
  } else if (
    subject.length < 3 ||
    subject.length > 120
  ) {
    errors.subject =
      "Subject must be between 3 and 120 characters.";
  }

  if (!message) {
    errors.message =
      "Message is required.";
  } else if (
    message.length < 10 ||
    message.length > 5000
  ) {
    errors.message =
      "Message must be between 10 and 5000 characters.";
  }

  if (
    category &&
    !allowedCategories.has(category)
  ) {
    errors.category =
      "Invalid support category selected.";
  }

  if (
    priority &&
    !allowedPriorities.has(priority)
  ) {
    errors.priority =
      "Invalid priority selected.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      fullName,
      email,
      subject,
      message,
      category,
      priority,
    },

    errors,
  };
}

/* ==========================================================================
   CONTACT
============================================================================ */

export function validateContactInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const name = normalizeName(
    pickFirst(
      payload,
      [
        "name",
        "fullName",
        "full_name",
      ]
    )
  );

  const email =
    normalizeEmail(payload.email);

  const phone =
    normalizePhone(payload.phone);

  const topic =
    clean(
      payload.topic ||
      payload.inquiryType ||
      "general"
    );

  const message =
    clean(payload.message);

  if (!name) {
    errors.name =
      "Name is required.";
  } else if (
    !isValidName(
      name,
      { min: 2, max: 100 }
    )
  ) {
    errors.name =
      "Enter a valid name.";
  }

  if (!email) {
    errors.email =
      "Email is required.";
  } else if (
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  if (
    phone &&
    !isValidPhone(phone)
  ) {
    errors.phone =
      "Enter a valid phone number.";
  }

  if (!topic) {
    errors.topic =
      "Topic is required.";
  } else if (
    topic.length > 80
  ) {
    errors.topic =
      "Topic is too long.";
  }

  if (!message) {
    errors.message =
      "Message is required.";
  } else if (
    message.length < 10 ||
    message.length > 5000
  ) {
    errors.message =
      "Message must be between 10 and 5000 characters.";
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      name,
      email,
      phone,
      topic,
      message,
    },

    errors,
  };
}

/* ==========================================================================
   REGULAR / FOUNDER SIGNUP
============================================================================ */

export function validateSignupInput(
  payload = {},
  {
    requirePassword = false,
    requireState = false,
  } = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const errors = {};

  const firstName = normalizeName(
    pickFirst(
      payload,
      ["firstName", "first_name"]
    )
  );

  const lastName = normalizeName(
    pickFirst(
      payload,
      ["lastName", "last_name"]
    )
  );

  const email =
    normalizeEmail(payload.email);

  const phone =
    normalizePhone(payload.phone);

  const city =
    clean(payload.city);

  const rawState = pickFirst(
    payload,
    [
      "stateCode",
      "state_code",
      "state",
    ]
  );

  const state =
    normalizeUSState(rawState);

  const rawType = pickFirst(
    payload,
    [
      "membershipType",
      "membership_type",
    ],
    MEMBERSHIP_TYPES.REGULAR
  );

  const membershipType =
    normalizeMembershipType(
      rawType
    );

  const referralName = clean(
    pickFirst(
      payload,
      [
        "referralName",
        "referral_name",
        "sponsorName",
        "sponsor_name",
      ]
    )
  );

  const rawReferralCode =
    pickFirst(
      payload,
      [
        "referralCode",
        "referral_code",
        "sponsorCode",
        "sponsor_code",
        "ref",
      ]
    );

  const referralCode =
    normalizeReferralCode(
      rawReferralCode
    );

  const interest =
    clean(payload.interest);

  const goals =
    clean(payload.goals);

  const agreed =
    consentAccepted(
      payload.agreed ??
      payload.agree
    );

  if (!firstName) {
    errors.firstName =
      "First name is required.";
  } else if (
    !isValidName(
      firstName,
      { min: 1, max: 100 }
    )
  ) {
    errors.firstName =
      "Enter a valid first name.";
  }

  if (!lastName) {
    errors.lastName =
      "Last name is required.";
  } else if (
    !isValidName(
      lastName,
      { min: 1, max: 100 }
    )
  ) {
    errors.lastName =
      "Enter a valid last name.";
  }

  if (!email) {
    errors.email =
      "Email is required.";
  } else if (
    !isValidEmail(payload.email)
  ) {
    errors.email =
      "Enter a valid email address.";
  }

  if (
    phone &&
    !isValidPhone(phone)
  ) {
    errors.phone =
      "Enter a valid phone number.";
  }

  if (city.length > 100) {
    errors.city =
      "City is too long.";
  }

  if (!membershipType) {
    errors.membershipType =
      "Choose regular or founder membership.";
  }

  if (
    clean(rawState) &&
    !state
  ) {
    errors.state =
      "Choose one of the 50 US states.";
  }

  if (
    (
      requireState ||
      membershipType ===
        MEMBERSHIP_TYPES.FOUNDER
    ) &&
    !state
  ) {
    errors.state =
      "A valid US enrollment state is required.";
  }

  if (
    referralName.length > 150
  ) {
    errors.referralName =
      "Referral name is too long.";
  }

  if (
    clean(rawReferralCode) &&
    !referralCode
  ) {
    errors.referralCode =
      "Enter a valid referral code or referral link.";
  }

  if (interest.length > 150) {
    errors.interest =
      "Interest value is too long.";
  }

  if (goals.length > 2000) {
    errors.goals =
      "Goals are too long.";
  }

  if (!agreed) {
    errors.agreed =
      "You must agree before continuing.";
  }

  const values = {
    firstName,
    lastName,
    email,
    phone,
    city,
    state,
    stateCode: state,
    membershipType,
    referralName,
    referralCode,
    interest,
    goals,
    agreed,
  };

  const hasPassword =
    requirePassword ||
    payload.password != null ||
    payload.confirmPassword != null ||
    payload.confirm_password != null;

  if (hasPassword) {
    const password =
      typeof payload.password === "string"
        ? payload.password
        : "";

    const confirmation =
      payload.confirmPassword ??
      payload.confirm_password;

    const confirmPassword =
      typeof confirmation === "string"
        ? confirmation
        : "";

    // Signup previously required eight characters.
    // Do not silently impose new uppercase/special-character
    // requirements on existing signup forms.
    if (
      password.length < 8 ||
      password.length > 128
    ) {
      errors.password =
        "Password must be between 8 and 128 characters.";
    }

    if (!confirmPassword) {
      errors.confirmPassword =
        "Please confirm your password.";
    } else if (
      password !== confirmPassword
    ) {
      errors.confirmPassword =
        "Passwords do not match.";
    }

    values.password = password;
    values.confirmPassword = confirmPassword;
  }

  return {
    valid:
      Object.keys(errors).length === 0,

    values,

    errors,
  };
}

/* ==========================================================================
   REFERRAL INPUT
============================================================================ */

export function validateReferralInput(
  payload = {},
  { required = true } = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const raw = pickFirst(
    payload,
    [
      "referralCode",
      "referral_code",
      "sponsorCode",
      "sponsor_code",
      "ref",
    ]
  );

  const referralCode =
    normalizeReferralCode(raw);

  const errors = {};

  if (
    (required || clean(raw)) &&
    !referralCode
  ) {
    errors.referralCode =
      "Enter a valid referral code or referral link.";
  }

  // Valid syntax still needs File 13's saved-code lookup
  // and SQL relationship guards.
  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      referralCode,
    },

    errors,
  };
}

/* ==========================================================================
   FOUNDER SIGNUP
============================================================================ */

export function validateFounderSignupInput(
  payload = {},
  options = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  return validateSignupInput(
    {
      ...payload,
      membershipType:
        MEMBERSHIP_TYPES.FOUNDER,
    },
    {
      ...options,
      requireState: true,
    }
  );
}

/* ==========================================================================
   FOUNDER CHECKOUT
============================================================================ */

export function validateFounderCheckoutInput(
  payload = {}
) {
  if (!isObject(payload)) {
    return invalidPayload();
  }

  const stateCode =
    normalizeUSState(
      pickFirst(
        payload,
        [
          "stateCode",
          "state_code",
          "state",
        ]
      )
    );

  const idempotencyKey = clean(
    pickFirst(
      payload,
      [
        "idempotencyKey",
        "idempotency_key",
        "requestId",
        "request_id",
      ]
    )
  );

  const errors = {};

  if (!stateCode) {
    errors.stateCode =
      "A valid US enrollment state is required.";
  }

  if (
    !/^[A-Za-z0-9:_-]{8,150}$/.test(
      idempotencyKey
    )
  ) {
    errors.idempotencyKey =
      "Provide a stable request identifier between 8 and 150 characters.";
  }

  // No caller amount, paid flag, seat number, member ID
  // or lifetime entitlement is forwarded.
  //
  // File 6 and the authenticated API determine those.
  return {
    valid:
      Object.keys(errors).length === 0,

    values: {
      stateCode,
      idempotencyKey,
    },

    errors,
  };
}

/* ==========================================================================
   SAFE OBJECT
============================================================================ */

export function safeObject(
  value,
  fallback = {}
) {
  return isObject(value)
    ? value
    : fallback;
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default {
  normalizeText,
  normalizeEmail,
  normalizeBoolean,
  normalizePhone,
  normalizeName,
  normalizeUSState,
  normalizeMembershipType,
  normalizeReferralCode,

  isValidEmail,
  isValidPhone,
  isValidName,
  isValidUSState,
  isStrongPassword,
  isValidPassword,

  validateRequiredFields,
  validateLoginInput,
  validateForgotPasswordInput,
  validateResetPasswordInput,
  validateChangePasswordInput,
  validateProfileInput,
  validatePortalSettingsInput,
  validateSupportInput,
  validateContactInput,
  validateSignupInput,
  validateReferralInput,
  validateFounderSignupInput,
  validateFounderCheckoutInput,

  safeObject,
};