// lib/access-offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT — OFFERS API
// FILE 1
// ============================================================
//
// Eat, Play and Shop use the Offers API.
//
// Travel uses the separate Travel SDK.
//
// Hosted Deals CVT SSO is independent of this module.
//
// Offers API authentication credentials must remain server-side.
//
// ============================================================
// DEFAULT CONFIGURATION
// ============================================================

const DEFAULT_ACCESS_ENVIRONMENT = "stage";

const DEFAULT_STAGE_BASE_URL =
  "https://offer.adcrws-stage.com";

const DEFAULT_PRODUCTION_BASE_URL =
  "https://offer.adcrws.com";

const DEFAULT_OFFERS_ENDPOINT_PATH =
  "/v1/offers";

const DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER =
  "2002479";

const DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER =
  "200783";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 100;
const DEFAULT_REQUEST_TIMEOUT_MS = 25000;

// ============================================================
// GENERAL HELPERS
// ============================================================

function normalizeString(value) {
  return String(value ?? "").trim();
}

function normalizeEmail(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeLower(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeUpper(value) {
  return normalizeString(value).toUpperCase();
}

function normalizeBoolean(value, fallback = false) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  const normalized = normalizeLower(value);

  if (
    ["true", "1", "yes", "y", "on", "enabled"]
      .includes(normalized)
  ) {
    return true;
  }

  if (
    ["false", "0", "no", "n", "off", "disabled"]
      .includes(normalized)
  ) {
    return false;
  }

  return fallback;
}

function normalizeNumber(value, fallback = 0) {
  const parsed = Number(value);

  return Number.isFinite(parsed)
    ? parsed
    : fallback;
}

function normalizeInteger(value, fallback = 0) {
  const parsed = Number.parseInt(
    String(value ?? ""),
    10
  );

  return Number.isFinite(parsed)
    ? parsed
    : fallback;
}

function positiveInteger(value, fallback) {
  const parsed = normalizeInteger(
    value,
    fallback
  );

  return parsed > 0
    ? parsed
    : fallback;
}

function clamp(value, minimum, maximum) {
  return Math.min(
    Math.max(value, minimum),
    maximum
  );
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (
      value !== undefined &&
      value !== null &&
      normalizeString(value) !== ""
    ) {
      return value;
    }
  }

  return "";
}

function firstArray(...values) {
  for (const value of values) {
    if (Array.isArray(value)) {
      return value;
    }
  }

  return [];
}

function uniqueStrings(values = []) {
  return Array.from(
    new Set(
      values
        .map(normalizeString)
        .filter(Boolean)
    )
  );
}

function cleanBaseUrl(value) {
  return normalizeString(value)
    .replace(/\/+$/, "");
}

function normalizePath(value) {
  const path = normalizeString(value);

  if (
    !path ||
    path === "/" ||
    ["root", "base"].includes(normalizeLower(path))
  ) {
    return "";
  }

  return path.startsWith("/")
    ? path
    : `/${path}`;
}

function safeJsonStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
}

function centsToDollars(value) {
  return Number(
    (normalizeNumber(value, 0) / 100).toFixed(2)
  );
}

function getEnv(name, fallback = "") {
  return normalizeString(
    process.env[name] ?? fallback
  );
}

function createAccessError(
  code,
  message,
  status = 502
) {
  const error = new Error(message);

  error.name = "AccessOffersError";
  error.code = code;
  error.status = status;

  return error;
}

// ============================================================
// INDEPENDENT OFFERS API ENVIRONMENT
// ============================================================
//
// ACCESS_OFFERS_ENVIRONMENT controls the Offers API.
//
// ACCESS_ENVIRONMENT remains a backward-compatible fallback.
//
// This allows the Offers API to remain in staging during
// provider review while other Access services use production.
//
// ============================================================

function getRawOffersEnvironment() {
  return normalizeLower(
    getEnv("ACCESS_OFFERS_ENVIRONMENT") ||
    getEnv("ACCESS_ENVIRONMENT") ||
    DEFAULT_ACCESS_ENVIRONMENT
  );
}

function getAccessOffersEnvironment() {
  const environment = getRawOffersEnvironment();

  if (
    ["production", "prod", "live"]
      .includes(environment)
  ) {
    return "production";
  }

  if (
    [
      "stage",
      "staging",
      "sandbox",
      "test",
      "development",
    ].includes(environment)
  ) {
    return "stage";
  }

  return "invalid";
}

function isAccessOffersProduction() {
  return (
    getAccessOffersEnvironment() === "production"
  );
}

function isAccessOffersStage() {
  return (
    getAccessOffersEnvironment() === "stage"
  );
}

// ============================================================
// OFFERS API BASE URL
// ============================================================

function getAccessOffersBaseUrl() {
  const configured =
    getEnv("ACCESS_OFFERS_API_BASE_URL") ||
    getEnv("ACCESS_OFFERS_BASE_URL");

  if (configured) {
    return cleanBaseUrl(configured);
  }

  return isAccessOffersProduction()
    ? DEFAULT_PRODUCTION_BASE_URL
    : DEFAULT_STAGE_BASE_URL;
}

// ============================================================
// OFFERS API CREDENTIAL
// ============================================================

function getAccessOffersToken() {
  if (isAccessOffersProduction()) {
    return (
      getEnv("ACCESS_OFFERS_PRODUCTION_API_TOKEN") ||
      getEnv("ACCESS_OFFERS_API_TOKEN")
    );
  }

  if (isAccessOffersStage()) {
    return (
      getEnv("ACCESS_OFFERS_STAGE_API_TOKEN") ||
      getEnv("ACCESS_OFFERS_API_TOKEN")
    );
  }

  return "";
}

function hasAccessOffersToken() {
  return Boolean(getAccessOffersToken());
}

// ============================================================
// ORGANIZATION AND PROGRAM IDENTIFIERS
// ============================================================

function getOrganizationCustomerIdentifier() {
  return (
    getEnv(
      "ACCESS_OFFERS_ORGANIZATION_CUSTOMER_IDENTIFIER"
    ) ||
    getEnv(
      "ACCESS_ORGANIZATION_CUSTOMER_IDENTIFIER"
    ) ||
    getEnv("ACCESS_ORGANIZATION_ID") ||
    DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER
  );
}

function getProgramCustomerIdentifier() {
  return (
    getEnv(
      "ACCESS_OFFERS_PROGRAM_CUSTOMER_IDENTIFIER"
    ) ||
    getEnv(
      "ACCESS_PROGRAM_CUSTOMER_IDENTIFIER"
    ) ||
    getEnv("ACCESS_PROGRAM_ID") ||
    DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER
  );
}

// ============================================================
// OFFERS API ENDPOINTS
// ============================================================

function getAccessOffersEndpointPath() {
  const configured = getEnv(
    "ACCESS_OFFERS_ENDPOINT_PATH"
  );

  return configured
    ? normalizePath(configured)
    : DEFAULT_OFFERS_ENDPOINT_PATH;
}

function getAccessOffersUrl() {
  return (
    getAccessOffersBaseUrl() +
    getAccessOffersEndpointPath()
  );
}

function getAccessOfferDetailPathTemplate() {
  return getEnv(
    "ACCESS_OFFERS_DETAIL_PATH_TEMPLATE"
  );
}

function validIdentifier(value, maximum = 256) {
  if (
    typeof value !== "string" &&
    !Number.isSafeInteger(value)
  ) {
    return false;
  }

  const id = String(value);

  return (
    Boolean(id) &&
    id.length <= maximum &&
    id !== "." &&
    id !== ".." &&
    !/[\s\x00-\x1f\x7f]/.test(id)
  );
}

function validApiPath(path) {
  if (
    !path ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[\\?#\s\x00-\x1f\x7f]/.test(path) ||
    /%2e|%2f|%5c/i.test(path)
  ) {
    return false;
  }

  return !path.split("/").some(
    part => part === "." || part === ".."
  );
}

function buildAccessOfferDetailPath(offerId) {
  if (!validIdentifier(offerId)) {
    throw createAccessError(
      "ACCESS_OFFER_ID_INVALID",
      "A valid Access offer identifier is required.",
      400
    );
  }

  const template =
    getAccessOfferDetailPathTemplate();

  if (!template) {
    return "";
  }

  if (
    !/\{offerId\}|\{offer_id\}|\{offer_key\}/.test(
      template
    )
  ) {
    throw createAccessError(
      "ACCESS_OFFER_DETAIL_TEMPLATE_INVALID",
      "The Access offer detail template is invalid.",
      503
    );
  }

  const id = encodeURIComponent(
    String(offerId)
  );

  const path = normalizePath(
    template.replace(
      /\{offerId\}|\{offer_id\}|\{offer_key\}/g,
      () => id
    )
  );

  if (
    !validApiPath(path) ||
    /[{}]/.test(path)
  ) {
    throw createAccessError(
      "ACCESS_OFFER_DETAIL_TEMPLATE_INVALID",
      "Invalid Access offer detail path.",
      503
    );
  }

  return path;
}

// ============================================================
// PAGINATION SETTINGS
// ============================================================

function getAccessOffersDefaultPageSize() {
  return clamp(
    positiveInteger(
      getEnv("ACCESS_OFFERS_PAGE_SIZE"),
      DEFAULT_PAGE_SIZE
    ),
    1,
    MAX_PAGE_SIZE
  );
}

function getAccessOffersMaxPages() {
  return clamp(
    positiveInteger(
      getEnv("ACCESS_OFFERS_MAX_PAGES"),
      DEFAULT_MAX_PAGES
    ),
    1,
    1000
  );
}

function getPageParameterName() {
  return (
    getEnv("ACCESS_OFFERS_PAGE_PARAM") ||
    "page"
  );
}

function getPageSizeParameterName() {
  return (
    getEnv("ACCESS_OFFERS_PAGE_SIZE_PARAM") ||
    "per_page"
  );
}

function getCursorParameterName() {
  return (
    getEnv("ACCESS_OFFERS_CURSOR_PARAM") ||
    "cursor"
  );
}

// ============================================================
// AUTHENTICATION MODE
// ============================================================

function getAccessOffersAuthMode() {
  const mode = normalizeLower(
    getEnv("ACCESS_OFFERS_AUTH_MODE") ||
    "query"
  );

  const aliases = {
    query: "query",
    access_token: "query",
    "access-token-query": "query",
    bearer: "bearer",
    authorization: "bearer",
    both: "both",
    "access-token": "access-token",
    "x-access-token": "x-access-token",
  };

  return Object.hasOwn(aliases, mode)
    ? aliases[mode]
    : "invalid";
}

// ============================================================
// CONFIGURATION VALIDATION
// ============================================================

function offersSettingsErrors() {
  const errors = {};

  const environment =
    getAccessOffersEnvironment();

  if (environment === "invalid") {
    errors.environment =
      "ACCESS_OFFERS_ENVIRONMENT must be stage or production.";
  }

  const expectedUrl =
    environment === "production"
      ? DEFAULT_PRODUCTION_BASE_URL
      : DEFAULT_STAGE_BASE_URL;

  try {
    const url = new URL(
      getAccessOffersBaseUrl()
    );

    if (
      url.protocol !== "https:" ||
      url.origin !== expectedUrl ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      errors.baseUrl =
        "The Offers API hostname does not match ACCESS_OFFERS_ENVIRONMENT.";
    }

  } catch {
    errors.baseUrl =
      "The Access Offers API base URL is invalid.";
  }

  if (getAccessOffersAuthMode() === "invalid") {
    errors.authMode =
      "ACCESS_OFFERS_AUTH_MODE is invalid.";
  }

  if (
    !validApiPath(
      getAccessOffersEndpointPath()
    )
  ) {
    errors.endpointPath =
      "ACCESS_OFFERS_ENDPOINT_PATH is invalid.";
  }

  if (environment === "production") {
    if (
      getOrganizationCustomerIdentifier() !==
      DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER
    ) {
      errors.organization =
        "The production organization ID is incorrect.";
    }

    if (
      getProgramCustomerIdentifier() !==
      DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER
    ) {
      errors.program =
        "The production program ID is incorrect.";
    }
  }

  const paginationNames = [
    getPageParameterName(),
    getPageSizeParameterName(),
    getCursorParameterName(),
  ];

  const reserved = new Set([
    "member_key",
    "access_token",
    "sanitize_html",
    "all_offers",
    "offer_key",
    "__proto__",
    "constructor",
    "prototype",
  ]);

  if (
    new Set(paginationNames).size !== 3 ||
    paginationNames.some(name =>
      !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) ||
      reserved.has(normalizeLower(name))
    )
  ) {
    errors.pagination =
      "Invalid Offers API pagination configuration.";
  }

  return errors;
}

function validateAccessOffersConfiguration() {
  const errors = offersSettingsErrors();

  if (!hasAccessOffersToken()) {
    errors.token =
      "The Access Offers API token is missing.";
  }

  if (!getOrganizationCustomerIdentifier()) {
    errors.organization =
      "The Access organization identifier is missing.";
  }

  if (!getProgramCustomerIdentifier()) {
    errors.program =
      "The Access program identifier is missing.";
  }

  return {
    valid: Object.keys(errors).length === 0,

    errors,

    config: getAccessOffersConfigForDebug(),
  };
}

// ============================================================
// CONFIGURATION DIAGNOSTICS
// ============================================================

function getAccessOffersConfigForDebug() {
  const environment =
    getAccessOffersEnvironment();

  const baseUrl = getAccessOffersBaseUrl();

  const approvedBase = [
    DEFAULT_STAGE_BASE_URL,
    DEFAULT_PRODUCTION_BASE_URL,
  ].includes(baseUrl);

  const endpointPath =
    getAccessOffersEndpointPath();

  const safePath = validApiPath(endpointPath)
    ? endpointPath
    : null;

  const detailTemplate =
    getAccessOfferDetailPathTemplate();

  return {
    environment,

    production: isAccessOffersProduction(),

    stage: isAccessOffersStage(),

    baseUrl: approvedBase
      ? baseUrl
      : null,

    endpointPath: safePath,

    url: approvedBase && safePath
      ? baseUrl + safePath
      : null,

    detailPathTemplate:
      validApiPath(detailTemplate)
        ? detailTemplate
        : null,

    organizationCustomerIdentifier:
      getOrganizationCustomerIdentifier(),

    programCustomerIdentifier:
      getProgramCustomerIdentifier(),

    hasToken: hasAccessOffersToken(),

    authMode: getAccessOffersAuthMode(),

    pageSize:
      getAccessOffersDefaultPageSize(),

    maxPages:
      getAccessOffersMaxPages(),

    pagination: {
      pageParam: getPageParameterName(),

      pageSizeParam:
        getPageSizeParameterName(),

      cursorParam: getCursorParameterName(),
    },
  };
}

function getAccessOffersIntegrationStatus() {
  const validation =
    validateAccessOffersConfiguration();

  return {
    configured: validation.valid,

    environment: getAccessOffersEnvironment(),

    hasToken: hasAccessOffersToken(),

    hasEndpoint: Boolean(
      getAccessOffersEndpointPath()
    ),

    baseUrl: validation.config.baseUrl,

    errors: validation.errors,
  };
}

// ============================================================
// OFFERS API AUTHENTICATION HEADERS
// ============================================================

function getAccessOffersHeaders(
  token,
  extraHeaders = {}
) {
  const cleanToken = normalizeString(token);

  if (
    !cleanToken ||
    /[\r\n]/.test(cleanToken)
  ) {
    throw createAccessError(
      "ACCESS_OFFERS_TOKEN_MISSING",
      "The Offers API credential is missing or invalid.",
      503
    );
  }

  const mode = getAccessOffersAuthMode();

  const headers = {
    Accept: "application/json",

    "Content-Type": "application/json",
  };

  for (const [name, value] of Object.entries(
    extraHeaders || {}
  )) {
    if (
      /^(authorization|access-token|x-access-token|cookie|host|proxy-authorization)$/i
        .test(name)
    ) {
      continue;
    }

    headers[name] = value;
  }

  if (
    mode === "bearer" ||
    mode === "both"
  ) {
    headers.Authorization =
      `Bearer ${cleanToken}`;
  }

  // Preserve the existing Offers header modes.
  // AMT authentication is configured separately.

  if (
    mode === "access-token" ||
    mode === "x-access-token" ||
    mode === "both"
  ) {
    headers["X-Access-Token"] =
      cleanToken;
  }

  return headers;
}

// ============================================================
// PARSE PROVIDER RESPONSE
// ============================================================

async function parseAccessOffersResponse(
  response
) {
  const body = await response.text();

  if (!body.trim()) {
    return {
      raw: "",
    };
  }

  try {
    const data = JSON.parse(body);

    if (
      isObject(data) ||
      Array.isArray(data)
    ) {
      return data;
    }

  } catch {
    // Prevent raw provider error pages from
    // being exposed to portal members.
  }

  return {
    raw: "",
  };
}

function accessOffersResponseFailed(data) {
  if (!isObject(data)) {
    return false;
  }

  function hasError(value) {
    if (Array.isArray(value)) {
      return value.length > 0;
    }

    if (isObject(value)) {
      return Object.keys(value).length > 0;
    }

    return Boolean(value);
  }

  return (
    data.success === false ||
    data.ok === false ||
    hasError(data.error) ||
    hasError(data.errors) ||
    [
      "failed",
      "failure",
      "error",
      "rejected",
      "denied",
    ].includes(
      normalizeLower(data.status)
    )
  );
}

function getAccessOffersErrorMessage(status) {
  switch (status) {
    case 400:
      return "Access rejected the submitted request.";

    case 401:
      return "Access Offers authentication was rejected.";

    case 403:
      return "Access rejected the member or program authorization.";

    case 404:
      return "The requested Access resource was not found.";

    case 429:
      return "Access Offers request limit reached.";

    default:
      return "Access Offers is temporarily unavailable.";
  }
}

// ============================================================
// BUILD SECURE REQUEST URL
// ============================================================

function buildAccessOffersRequestUrl(
  path = "",
  query = {}
) {
  const endpoint = normalizePath(path);

  if (
    endpoint &&
    !validApiPath(endpoint)
  ) {
    throw createAccessError(
      "ACCESS_OFFERS_PATH_INVALID",
      "Invalid Access Offers request path.",
      400
    );
  }

  const url = new URL(
    getAccessOffersBaseUrl() + endpoint
  );

  for (const [key, value] of Object.entries(
    query || {}
  )) {
    if (
      value === undefined ||
      value === null ||
      value === ""
    ) {
      continue;
    }

    if (
      normalizeLower(key) === "access_token"
    ) {
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        if (
          item !== undefined &&
          item !== null &&
          normalizeString(item)
        ) {
          url.searchParams.append(
            key,
            String(item)
          );
        }
      }

      continue;
    }

    url.searchParams.set(
      key,
      String(value)
    );
  }

  return url.toString();
}

// ============================================================
// MAIN ACCESS OFFERS REQUEST
// ============================================================

async function accessOffersRequest(
  path,
  options = {}
) {
  const errors = offersSettingsErrors();

  if (Object.keys(errors).length) {
    throw createAccessError(
      "ACCESS_OFFERS_CONFIGURATION_INVALID",
      Object.values(errors)[0],
      503
    );
  }

  const token =
    normalizeString(options.token) ||
    getAccessOffersToken();

  if (!token) {
    throw createAccessError(
      "ACCESS_OFFERS_TOKEN_MISSING",
      "Access Offers API credential is missing.",
      503
    );
  }

  const method = normalizeUpper(
    options.method || "GET"
  );

  const timeoutMs = clamp(
    positiveInteger(
      options.timeoutMs,
      DEFAULT_REQUEST_TIMEOUT_MS
    ),
    1000,
    60000
  );

  const requestUrl = options.url
    ? normalizeString(options.url)
    : buildAccessOffersRequestUrl(
        path,
        options.query || {}
      );

  let url;

  try {
    url = new URL(requestUrl);

  } catch {
    throw createAccessError(
      "ACCESS_OFFERS_URL_INVALID",
      "Invalid Access Offers URL.",
      400
    );
  }

  const expectedOrigin = new URL(
    getAccessOffersBaseUrl()
  ).origin;

  if (
    url.protocol !== "https:" ||
    url.origin !== expectedOrigin ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw createAccessError(
      "ACCESS_OFFERS_URL_NOT_ALLOWED",
      "The Access Offers request host is not allowed.",
      400
    );
  }

  const mode = getAccessOffersAuthMode();

  url.searchParams.delete("access_token");

  if (
    mode === "query" ||
    mode === "both"
  ) {
    url.searchParams.set(
      "access_token",
      token
    );
  }

  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const fetchOptions = {
      method,

      headers: getAccessOffersHeaders(
        token,
        options.headers || {}
      ),

      signal: controller.signal,

      redirect: "error",

      cache: "no-store",
    };

    if (
      options.body !== undefined &&
      method !== "GET" &&
      method !== "HEAD"
    ) {
      fetchOptions.body =
        typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body);
    }

    const response = await fetch(
      url.toString(),
      fetchOptions
    );

    const data =
      await parseAccessOffersResponse(
        response
      );

    if (
      !response.ok ||
      accessOffersResponseFailed(data) ||
      (
        isObject(data) &&
        typeof data.raw === "string"
      )
    ) {
      const error = createAccessError(
        "ACCESS_OFFERS_REQUEST_FAILED",

        response.ok
          ? "Access returned an unsuccessful or unreadable response."
          : getAccessOffersErrorMessage(
              response.status
            ),

        response.ok
          ? 502
          : response.status
      );

      error.response = {
        status: response.status,

        message:
          "The Access Offers request was rejected.",
      };

      throw error;
    }

    return {
      success: true,
      ok: true,

      status: response.status,

      statusText: response.statusText,

      url: url.origin + url.pathname,

      response: data,

      headers: {
        contentType:
          response.headers.get("content-type"),

        link: null,
      },
    };

  } catch (error) {
    if (
      error?.name === "AbortError" ||
      controller.signal.aborted
    ) {
      throw createAccessError(
        "ACCESS_OFFERS_TIMEOUT",
        "Access Offers API request timed out.",
        504
      );
    }

    if (
      typeof error?.code === "string" &&
      error.code.startsWith("ACCESS_")
    ) {
      throw error;
    }

    throw createAccessError(
      "ACCESS_OFFERS_NETWORK_ERROR",
      "Unable to connect to Access Offers.",
      502
    );

  } finally {
    clearTimeout(timeout);
  }
}

// ============================================================
// RESPONSE EXTRACTION
// ============================================================

function unwrapAccessResponse(result) {
  if (
    isObject(result?.response) ||
    Array.isArray(result?.response)
  ) {
    return result.response;
  }

  if (
    isObject(result) ||
    Array.isArray(result)
  ) {
    return result;
  }

  return {};
}

function extractOfferRows(result) {
  const data = unwrapAccessResponse(result);

  if (Array.isArray(data)) {
    return data;
  }

  return firstArray(
    data.offers,
    data.results,
    data.items,
    data.records,
    data.data?.offers,
    data.data?.results,
    data.data?.items,
    data.data,
    data.response?.offers,
    data.response?.results,
    data.response?.items
  );
}

// ============================================================
// PAGINATION METADATA
// ============================================================

function extractPaginationMeta(result) {
  const data = unwrapAccessResponse(result);

  const pagination = isObject(data.pagination)
    ? data.pagination
    : isObject(data.meta?.pagination)
      ? data.meta.pagination
      : {};

  const meta = isObject(data.meta)
    ? data.meta
    : {};

  const info = isObject(data.info)
    ? data.info
    : {};

  const cursorRaw = firstNonEmpty(
    pagination.next_cursor,
    pagination.nextCursor,
    meta.next_cursor,
    meta.nextCursor,
    data.next_cursor,
    data.nextCursor,
    data.cursor?.next,
    data.next
  );

  const nextCursor =
    typeof cursorRaw === "string" &&
    !/^https?:\/\//i.test(cursorRaw)
      ? normalizeString(cursorRaw)
      : "";

  const nextPage = normalizeInteger(
    firstNonEmpty(
      pagination.next_page,
      pagination.nextPage,
      meta.next_page,
      meta.nextPage,
      data.next_page,
      data.nextPage
    ),
    0
  );

  const page = normalizeInteger(
    firstNonEmpty(
      pagination.page,
      pagination.current_page,
      pagination.currentPage,
      info.current_page,
      meta.page,
      data.page
    ),
    0
  );

  const totalPages = normalizeInteger(
    firstNonEmpty(
      pagination.total_pages,
      pagination.totalPages,
      info.total_pages,
      meta.total_pages,
      meta.totalPages,
      data.total_pages,
      data.totalPages
    ),
    0
  );

  const totalRaw = firstNonEmpty(
    pagination.total,
    pagination.total_count,
    pagination.totalCount,
    info.total_results,
    meta.total,
    meta.total_count,
    meta.totalCount,
    data.total,
    data.total_count,
    data.totalCount
  );

  const hasMoreRaw = firstNonEmpty(
    pagination.has_more,
    pagination.hasMore,
    meta.has_more,
    meta.hasMore,
    data.has_more,
    data.hasMore
  );

  const hasMore =
    normalizeString(hasMoreRaw) !== ""
      ? normalizeBoolean(hasMoreRaw)
      : nextCursor || nextPage > 0
        ? true
        : totalPages > 0 && page > 0
          ? page < totalPages
          : null;

  return {
    nextCursor: nextCursor || null,

    nextPage: nextPage > 0
      ? nextPage
      : null,

    page: page > 0
      ? page
      : null,

    totalPages: totalPages > 0
      ? totalPages
      : null,

    total: normalizeString(totalRaw)
      ? normalizeInteger(totalRaw, 0)
      : null,

    hasMore,
  };
}

// ============================================================
// DISPLAY HELPERS
// ============================================================

function displayText(value) {
  if (
    typeof value === "string" ||
    typeof value === "number"
  ) {
    return normalizeString(value);
  }

  if (Array.isArray(value)) {
    return uniqueStrings(
      value.map(displayText)
    ).join("\n\n");
  }

  if (isObject(value)) {
    return firstDisplayText(
      value.text,
      value.description,
      value.content,
      value.value,
      value.display_text,
      value.displayText
    );
  }

  return "";
}

function firstDisplayText(...values) {
  for (const value of values) {
    const result = displayText(value);

    if (result) {
      return result;
    }
  }

  return "";
}

function combineDisplayText(...values) {
  return uniqueStrings(
    values.map(displayText)
  ).join("\n\n");
}

function displayRecord(value) {
  if (!isObject(value)) {
    return {};
  }

  const data = isObject(value.data)
    ? value.data
    : {};

  const attributes = isObject(data.attributes)
    ? data.attributes
    : isObject(value.attributes)
      ? value.attributes
      : {};

  return {
    ...attributes,
    ...data,
    ...value,
  };
}

// ============================================================
// SAFE PUBLIC URLS
// ============================================================

function safePublicUrl(value) {
  const input = normalizeString(value);

  if (
    !input ||
    input.length > 16384 ||
    /[\x00-\x1f\x7f]/.test(input)
  ) {
    return "";
  }

  try {
    const url = new URL(input);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      return "";
    }

    for (const key of url.searchParams.keys()) {
      if (
        [
          "access_token",
          "api_key",
          "apikey",
          "authorization",
          "cvt",
        ].includes(normalizeLower(key))
      ) {
        return "";
      }
    }

    return url.toString();

  } catch {
    return "";
  }
}

// ============================================================
// OFFER IMAGES AND LOGOS
// ============================================================

function normalizeImageUrl(value) {
  if (typeof value === "string") {
    const input = normalizeString(value);

    if (input.startsWith("//")) {
      return safePublicUrl("https:" + input);
    }

    return safePublicUrl(input);
  }

  if (isObject(value)) {
    const record = displayRecord(value);

    return normalizeImageUrl(
      firstNonEmpty(
        record.url,
        record.src,
        record.href,
        record.image_url,
        record.imageUrl,
        record.logo_url,
        record.logoUrl
      )
    );
  }

  return "";
}

function extractImageUrls(source = {}) {
  const candidates = [
    source.offer_photo_url,
    source.image,
    source.image_url,
    source.imageUrl,
    source.logo,
    source.logo_url,
    source.logoUrl,
    source.thumbnail,
    source.thumbnail_url,
    source.thumbnailUrl,
    source.hero_image,
    source.heroImage,
  ];

  if (Array.isArray(source.images)) {
    candidates.push(...source.images);
  }

  return uniqueStrings(
    candidates
      .map(normalizeImageUrl)
      .filter(Boolean)
  );
}

// ============================================================
// LOCATION EXTRACTION
// ============================================================

function locationRows(source = {}) {
  const candidates = [
    source.locations,
    source.location_list,
    source.locationList,
    source.participating_locations,
    source.participatingLocations,
    source.locations?.data,
    source.locations?.results,
    source.participating_locations?.data,
    source.participatingLocations?.data,
    source.location_list?.data,
  ];

  for (const rows of candidates) {
    if (
      Array.isArray(rows) &&
      rows.length
    ) {
      return rows;
    }
  }

  const physical = source.physical_location;

  if (Array.isArray(physical)) {
    return physical;
  }

  if (Array.isArray(physical?.data)) {
    return physical.data;
  }

  if (isObject(physical)) {
    return [displayRecord(physical)];
  }

  return isObject(source.location)
    ? [source.location]
    : [];
}

function nullableCoordinate(
  value,
  minimum,
  maximum
) {
  if (
    value === undefined ||
    value === null ||
    normalizeString(value) === "" ||
    typeof value === "boolean"
  ) {
    return null;
  }

  const number = Number(value);

  return (
    Number.isFinite(number) &&
    number >= minimum &&
    number <= maximum
  )
    ? number
    : null;
}

// ============================================================
// NORMALIZE PARTICIPATING LOCATIONS
// ============================================================

function normalizeAccessLocation(location = {}) {
  if (!isObject(location)) {
    return null;
  }

  location = displayRecord(location);

  const address = displayRecord(
    location.address
  );

  const fields = {
    ...address,

    ...Object.fromEntries(
      Object.entries(location).filter(
        ([, value]) =>
          value !== undefined &&
          value !== null &&
          value !== ""
      )
    ),
  };

  const address1 = firstDisplayText(
    fields.address1,
    fields.address_1,
    fields.addressLine1,
    fields.address_line_1,
    fields.address_line1,
    fields.street_address_1,
    fields.street_address1,
    fields.street_address,
    fields.street,
    address.line1,
    address.line_1,
    address.street1,
    address.street_address,
    address.address_line_1,

    typeof location.address === "string"
      ? location.address
      : ""
  );

  const address2 = firstDisplayText(
    fields.address2,
    fields.address_2,
    fields.addressLine2,
    fields.address_line_2,
    fields.address_line2,
    fields.street_address_2,
    fields.street_address2,
    fields.extended_street_address,
    address.line2,
    address.line_2,
    address.street2
  );

  const city = firstDisplayText(
    fields.city_locality,
    fields.city,
    fields.locality
  );

  const state = firstDisplayText(
    fields.state_region,
    fields.state,
    fields.region,
    fields.province,
    fields.administrative_area,
    fields.state_code
  );

  const postalCode = firstDisplayText(
    fields.postal_code,
    fields.postalCode,
    fields.zip,
    fields.zip_code,
    fields.zipCode,
    fields.postcode
  );

  const country = firstDisplayText(
    fields.country,
    fields.country_code,
    fields.countryCode
  );

  const fullAddress = firstDisplayText(
    location.full_address,
    location.fullAddress,
    location.formatted_address,
    address.formatted_address,
    address.formattedAddress
  ) || [
    address1,
    address2,
    city,
    state,
    postalCode,
    country,
  ].filter(Boolean).join(", ");

  const latitude = nullableCoordinate(
    firstNonEmpty(
      location.latitude,
      location.lat
    ),
    -90,
    90
  );

  const longitude = nullableCoordinate(
    firstNonEmpty(
      location.longitude,
      location.lng,
      location.lon
    ),
    -180,
    180
  );

  return {
    id: normalizeString(
      firstNonEmpty(
        location.location_key,
        location.id,
        location.location_id,
        location.locationId,
        location.token
      )
    ) || null,

    name: normalizeString(
      firstNonEmpty(
        location.name,
        location.location_name,
        location.locationName
      )
    ) || null,

    address1: address1 || null,
    address2: address2 || null,
    fullAddress: fullAddress || null,

    city: city || null,
    state: state || null,
    postalCode: postalCode || null,
    country: country || null,

    latitude,
    longitude,

    onlineExclusive: normalizeBoolean(
      firstNonEmpty(
        location.online_exclusive,
        location.onlineExclusive
      )
    ),

    phone: normalizeString(
      firstNonEmpty(
        location.phone,
        location.phone_number,
        location.phoneNumber
      )
    ) || null,

    website: safePublicUrl(
      firstNonEmpty(
        location.website,
        location.url,
        location.website_url,
        location.websiteUrl,
        location.web_address
      )
    ) || null,

    distance: normalizeNumber(
      firstNonEmpty(
        location.distance,
        location.distance_miles,
        location.distanceMiles
      ),
      0
    ) || null,
  };
}

// ============================================================
// NORMALIZE MERCHANT
// ============================================================

function normalizeAccessMerchant(merchant = {}) {
  if (typeof merchant === "string") {
    merchant = {
      name: merchant,
    };
  }

  merchant = displayRecord(merchant);

  const images = extractImageUrls(merchant);

  const locations = locationRows(merchant)
    .map(normalizeAccessLocation)
    .filter(Boolean);

  return {
    id: normalizeString(
      firstNonEmpty(
        merchant.store_key,
        merchant.merchant_key,
        merchant.id,
        merchant.merchant_id,
        merchant.merchantId,
        merchant.token
      )
    ) || null,

    name: firstDisplayText(
      merchant.name,
      merchant.store_name,
      merchant.business_name,
      merchant.businessName,
      merchant.merchant_name,
      merchant.merchantName,
      merchant.title
    ),

    description: firstDisplayText(
      merchant.description,
      merchant.long_description,
      merchant.short_description,
      merchant.summary
    ) || null,

    website: safePublicUrl(
      firstNonEmpty(
        merchant.website,
        merchant.url,
        merchant.website_url,
        merchant.websiteUrl
      )
    ) || null,

    logo:
      normalizeImageUrl(merchant.logo) ||
      normalizeImageUrl(merchant.logo_url) ||
      normalizeImageUrl(merchant.logoUrl) ||
      images[0] ||
      null,

    images,
    locations,
  };
}

// ============================================================
// NORMALIZE CATEGORIES
// ============================================================

function normalizeCategory(category) {
  if (typeof category === "string") {
    category = {
      name: category,
    };
  }

  if (!isObject(category)) {
    return null;
  }

  category = displayRecord(category);

  const name = firstDisplayText(
    category.name,
    category.title,
    category.label,
    category.category_name,
    category.categoryName
  );

  if (!name) {
    return null;
  }

  return {
    id: normalizeString(
      firstNonEmpty(
        category.id,
        category.category_id,
        category.categoryId,
        category.category_key,
        category.token
      )
    ) || null,

    name,

    slug: normalizeString(category.slug) ||
      normalizeLower(name)
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, ""),
  };
}

// ============================================================
// REDEMPTION TYPES
// ============================================================

const REDEMPTION_LABELS = Object.freeze({
  instore_show: "In-store Show",
  instore_print: "In-store Print",
  call: "Call",
  online_link: "Online Link",
  code: "Promotional Code",
  barcode: "Barcode",
  qr_code: "QR Code",
});

function redemptionType(value) {
  const raw = typeof value === "string"
    ? value
    : firstDisplayText(
        value?.type,
        value?.redemption_type,
        value?.redemptionType,
        value?.method,
        value?.name,
        value?.key
      );

  const key = normalizeLower(raw)
    .replace(/[^a-z0-9]/g, "");

  const aliases = {
    instoreshow: "instore_show",
    instoreshowcoupon: "instore_show",

    instoreprint: "instore_print",
    instorelinktoprint: "instore_print",
    instoreprintcoupon: "instore_print",

    call: "call",
    phonecall: "call",

    online: "online_link",
    onlinelink: "online_link",
    onlineurl: "online_link",

    code: "code",
    promocode: "code",
    couponcode: "code",

    barcode: "barcode",

    qr: "qr_code",
    qrcode: "qr_code",
  };

  return Object.hasOwn(aliases, key)
    ? aliases[key]
    : normalizeString(raw);
}

// ============================================================
// REDEMPTION INSTRUCTIONS
// ============================================================

function redemptionDisplayInstructions(
  offer,
  redemption,
  typeRows
) {
  const byType = new Map();
  const general = [];

  function add(value, type = "", depth = 0) {
    if (
      value == null ||
      depth > 10
    ) {
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        add(item, type, depth + 1);
      }

      return;
    }

    if (isObject(value)) {
      const record = displayRecord(value);

      const ownType =
        redemptionType(record) || type;

      const fields = [
        "display_instructions",
        "displayInstructions",
        "display_instruction",
        "redemption_instructions",
        "redemptionInstructions",
        "instructions",
        "instruction",
        "text",
        "description",
        "content",
        "display_text",
        "displayText",
        "value",
        "instruction_text",
        "instructionText",
      ];

      for (const field of fields) {
        add(
          record[field],
          ownType,
          depth + 1
        );
      }

      for (const [key, entry] of Object.entries(
        record
      )) {
        const normalized = redemptionType(key);

        if (
          [
            "instore_show",
            "instore_print",
            "call",
            "online_link",
          ].includes(normalized)
        ) {
          add(
            entry,
            normalized,
            depth + 1
          );
        }
      }

      return;
    }

    if (
      typeof value !== "string" ||
      !value.trim()
    ) {
      return;
    }

    const key = redemptionType(type);

    if (!key) {
      general.push(value.trim());
      return;
    }

    const messages = byType.get(key) || [];

    messages.push(value.trim());

    byType.set(key, messages);
  }

  const sources = [
    redemption.instructions,
    redemption.display_instructions,
    redemption.displayInstructions,
    redemption.display_instruction,
    redemption.redemption_instructions,
    redemption.redemptionInstructions,
    redemption.instruction,

    offer.redemption_instructions,
    offer.redemptionInstructions,
    offer.display_instructions,
    offer.displayInstructions,
    offer.display_instruction,
    offer.instructions,
  ];

  for (const source of sources) {
    add(source);
  }

  for (const row of typeRows) {
    if (!isObject(row)) {
      continue;
    }

    const type = redemptionType(row);

    add(row.display_instructions, type);
    add(row.displayInstructions, type);
    add(row.instructions, type);
    add(row.redemption_instructions, type);
    add(row.redemptionInstructions, type);
    add(row.instruction, type);
    add(row.instruction_text, type);
  }

  for (const kind of [
    "instore_show",
    "instore_print",
    "call",
    "online_link",
  ]) {
    for (const source of [offer, redemption]) {
      add(source[kind + "_instructions"], kind);

      add(
        source[kind + "_display_instructions"],
        kind
      );

      if (isObject(source[kind])) {
        add(source[kind].instructions, kind);
        add(source[kind].display_instructions, kind);
      }
    }
  }

  const instructionsByType = Array.from(
    byType,

    ([type, messages]) => ({
      type,

      label: Object.hasOwn(
        REDEMPTION_LABELS,
        type
      )
        ? REDEMPTION_LABELS[type]
        : type,

      instructions: uniqueStrings(messages)
        .join("\n\n"),
    })
  );

  return {
    instructionsByType,

    instructions: uniqueStrings([
      ...general,

      ...instructionsByType.map(
        item => `${item.label}: ${item.instructions}`
      ),
    ]).join("\n\n"),
  };
}

// ============================================================
// NORMALIZE REDEMPTION INFORMATION
// ============================================================

function normalizeRedemption(offer = {}) {
  const redemption = displayRecord(
    offer.redemption
  );

  const typeRows = [
    offer.redemption_types,
    offer.redemptionTypes,
    redemption.types,
    redemption.redemption_types,
    redemption.redemptionTypes,
    offer.redemption_methods,
    offer.redemptionMethods,
    redemption.methods,

    Array.isArray(offer.redemption)
      ? offer.redemption
      : null,
  ]
    .flatMap(value => {
      if (Array.isArray(value)) {
        return value;
      }

      if (Array.isArray(value?.data)) {
        return value.data;
      }

      if (isObject(value)) {
        const grouped = Object.entries(
          displayRecord(value)
        )
          .filter(([key, entry]) =>
            Object.hasOwn(
              REDEMPTION_LABELS,
              redemptionType(key)
            ) &&
            (
              isObject(entry) ||
              entry === true
            )
          )
          .map(([key, entry]) => ({
            ...displayRecord(entry),
            type: redemptionType(key),
          }));

        if (grouped.length) {
          return grouped;
        }
      }

      return value ? [value] : [];
    })
    .map(value =>
      isObject(value)
        ? displayRecord(value)
        : value
    );

  const redemptionTypes = uniqueStrings(
    typeRows.map(redemptionType)
  );

  const onlineUrl = safePublicUrl(
    firstNonEmpty(
      redemption.url,
      redemption.online_url,
      redemption.onlineUrl,
      offer.redemption_url,
      offer.redemptionUrl,
      offer.claim_url,
      offer.claimUrl
    )
  );

  const code = normalizeString(
    firstNonEmpty(
      redemption.code,
      redemption.promo_code,
      redemption.promoCode,
      offer.redemption_code,
      offer.redemptionCode,
      offer.promo_code,
      offer.promoCode
    )
  );

  const barcode = normalizeString(
    firstNonEmpty(
      redemption.barcode,
      redemption.barcode_value,
      redemption.barcodeValue,
      offer.barcode,
      offer.barcode_value,
      offer.barcodeValue
    )
  );

  const qrCode = normalizeString(
    firstNonEmpty(
      redemption.qr_code,
      redemption.qrCode,
      redemption.qr_code_url,
      redemption.qrCodeUrl,
      offer.qr_code,
      offer.qrCode,
      offer.qr_code_url,
      offer.qrCodeUrl
    )
  );

  const {
    instructions,
    instructionsByType,
  } = redemptionDisplayInstructions(
    offer,
    redemption,
    typeRows
  );

  const method = firstDisplayText(
    redemption.method,
    offer.redemption_method
  );

  const types = uniqueStrings([
    ...redemptionTypes,

    ...instructionsByType.map(
      item => item.type
    ),
  ]);

  return {
    types,

    method: method || null,

    onlineUrl: onlineUrl || null,
    code: code || null,
    barcode: barcode || null,
    qrCode: qrCode || null,

    instructions: instructions || null,
    instructionsByType,

    requiresClaim: normalizeBoolean(
      firstNonEmpty(
        redemption.requires_claim,
        redemption.requiresClaim,
        offer.requires_claim,
        offer.requiresClaim
      ),
      false
    ),

    redeemable: Boolean(
      onlineUrl ||
      code ||
      barcode ||
      qrCode ||
      redemptionTypes.length
    ),
  };
}

// ============================================================
// NORMALIZE INDIVIDUAL OFFER
// ============================================================

function normalizeAccessOffer(
  offer = {},
  index = 0
) {
  if (!isObject(offer)) {
    return null;
  }

  offer = displayRecord(offer);

  const providerStore = displayRecord(
    offer.offer_store
  );

  const store = {
    ...displayRecord(offer.store),
    ...providerStore,
  };

  const nestedMerchant = displayRecord(
    offer.merchant
  );

  const business = displayRecord(
    [
      offer.business,
      store.business,
      nestedMerchant.business,
    ].find(isObject)
  );

  const merchantSource = {
    ...business,
    ...store,
    ...nestedMerchant,

    id: firstNonEmpty(
      nestedMerchant.id,
      nestedMerchant.merchant_key,
      store.store_key,
      store.id,
      business.business_key,
      business.id,
      offer.business_key,
      offer.store_key,
      offer.merchant_key,
      offer.merchant_id,
      offer.merchantId
    ),

    name: firstDisplayText(
      nestedMerchant.name,
      nestedMerchant.merchant_name,
      nestedMerchant.business_name,
      nestedMerchant.businessName,
      nestedMerchant.display_name,
      nestedMerchant.displayName,

      store.name,
      store.store_name,
      store.business_name,
      store.display_name,
      store.displayName,
      store.businessName,

      business.name,
      business.business_name,
      business.businessName,
      business.display_name,
      business.displayName,

      typeof offer.business === "string"
        ? offer.business
        : "",

      typeof offer.store === "string"
        ? offer.store
        : "",

      offer.store_name,
      offer.merchant_name,
      offer.merchantName,
      offer.business_name,
      offer.businessName,

      typeof offer.merchant === "string"
        ? offer.merchant
        : ""
    ),

    logo:
      normalizeImageUrl(nestedMerchant.logo) ||
      normalizeImageUrl(nestedMerchant.logo_url) ||
      normalizeImageUrl(store.logo) ||
      normalizeImageUrl(store.logo_url) ||
      normalizeImageUrl(business.logo) ||
      normalizeImageUrl(business.logo_url) ||
      normalizeImageUrl(business.logoUrl) ||
      normalizeImageUrl(offer.business_logo) ||
      normalizeImageUrl(offer.business_logo_url) ||
      normalizeImageUrl(offer.businessLogo) ||
      normalizeImageUrl(offer.store_logo) ||
      normalizeImageUrl(offer.store_logo_url) ||
      normalizeImageUrl(offer.merchant_logo) ||
      normalizeImageUrl(offer.merchantLogo) ||
      normalizeImageUrl(offer.logo_url),

    description: firstDisplayText(
      nestedMerchant.description,
      store.description,
      store.long_description,
      business.description,
      offer.store_description,
      offer.merchant_description
    ),

    locations: locationRows(nestedMerchant).length
      ? locationRows(nestedMerchant)
      : locationRows(store).length
        ? locationRows(store)
        : locationRows(business),
  };

  const merchant = normalizeAccessMerchant(
    merchantSource
  );

  const locations = locationRows(offer)
    .map(normalizeAccessLocation)
    .filter(Boolean);

  if (
    !locations.length &&
    merchant.locations.length
  ) {
    locations.push(...merchant.locations);
  }

  if (
    !locations.length &&
    Object.keys(providerStore).length
  ) {
    const location = normalizeAccessLocation(
      providerStore
    );

    if (
      location &&
      (
        location.address1 ||
        providerStore.full_address ||
        providerStore.fullAddress ||
        providerStore.address?.formatted_address
      )
    ) {
      locations.push(location);

      merchant.locations = [...locations];
    }
  }

  const rawCategories = [
    ...firstArray(
      offer.categories,
      offer.category_list,
      offer.categoryList,
      offer.categories?.data
    ),
  ];

  if (
    !rawCategories.length &&
    offer.category
  ) {
    rawCategories.push(offer.category);
  }

  const categories = rawCategories
    .map(normalizeCategory)
    .filter(Boolean);

  const images = uniqueStrings([
    normalizeImageUrl(offer.offer_photo_url),

    ...extractImageUrls(offer),
    ...merchant.images,
  ]);

  const redemption = normalizeRedemption(
    offer
  );

  const offerId = normalizeString(
    firstNonEmpty(
      offer.offer_key,
      offer.offerKey,
      offer.id,
      offer.offer_id,
      offer.offerId,
      offer.token,
      offer.offer_token,
      offer.offerToken
    )
  );

  const title = firstDisplayText(
    offer.title,
    offer.name,
    offer.offer_title,
    offer.offerTitle,
    offer.headline
  );

  const description = firstDisplayText(
    offer.description,
    offer.long_description,
    offer.offer_description,
    offer.offerDescription,
    offer.details,
    offer.summary,
    offer.short_description
  );

  const discountText = [
    offer.discount_text,
    offer.discountText,
    offer.savings_text,
    offer.savingsText,
    offer.savings_amount,
    offer.discount_value,
    offer.discount,
    offer.savings,
    offer.offer_value,
    offer.offerValue,
  ]
    .map(displayText)
    .find(value =>
      value &&
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
    ) || title;

  const terms = combineDisplayText(
    offer.terms,
    offer.terms_of_use,
    offer.termsOfUse,
    offer.offer_terms,
    offer.terms_and_conditions,
    offer.termsAndConditions,
    offer.disclaimer,
    offer.restrictions
  );

  const featured = normalizeBoolean(
    firstNonEmpty(
      offer.featured,
      offer.is_featured,
      offer.isFeatured
    ),
    false
  );

  const online = normalizeBoolean(
    firstNonEmpty(
      offer.online,
      offer.is_online,
      offer.isOnline,
      offer.online_only,
      offer.onlineOnly
    ),

    Boolean(redemption.onlineUrl) ||
    redemption.types.includes("online_link") ||
    locations.some(
      location => location.onlineExclusive
    )
  );

  const local = normalizeBoolean(
    firstNonEmpty(
      offer.local,
      offer.is_local,
      offer.isLocal
    ),
    locations.length > 0
  );

  const status = normalizeString(
    firstNonEmpty(
      offer.status,
      offer.offer_status,
      offer.offerStatus
    )
  );

  const active =
    normalizeBoolean(offer.active, true) &&
    ![
      "inactive",
      "expired",
      "disabled",
      "closed",
      "deleted",
      "suspended",
    ].includes(normalizeLower(status));

  return {
    id: offerId || `access-offer-${index + 1}`,

    accessOfferId: offerId || null,
    offerKey: offerId || null,
    offer_key: offerId || null,

    title: title || merchant.name || "Member Offer",

    description: description || null,

    shortDescription: firstDisplayText(
      offer.short_description,
      offer.shortDescription
    ) || null,

    discountText: discountText || null,
    savingsText: discountText || null,

    merchant,

    merchantName: merchant.name || "",
    businessName: merchant.name || "",

    merchantDescription:
      merchant.description || null,

    categories,

    category: categories[0] || null,

    categoryName:
      categories[0]?.name || null,

    locations,
    images,

    image:
      images[0] ||
      merchant.logo ||
      null,

    logo: merchant.logo || null,

    featured,
    online,
    local,

    national: normalizeBoolean(
      firstNonEmpty(
        offer.national_offer,
        offer.national
      )
    ),

    active,

    status: status || (
      active ? "active" : "inactive"
    ),

    terms: terms || null,

    redemption,

    redeemable:
      Boolean(offerId) &&
      active &&
      redemption.redeemable,

    requiresClaim: redemption.requiresClaim,

    startsAt: safeDate(
      firstNonEmpty(
        offer.starts_at,
        offer.startsAt,
        offer.start_date,
        offer.startDate,
        offer.started_on
      )
    ),

    expiresAt: safeDate(
      firstNonEmpty(
        offer.expires_at,
        offer.expiresAt,
        offer.expiration_date,
        offer.expirationDate,
        offer.end_date,
        offer.endDate,
        offer.expires_on
      )
    ),

    createdAt: safeDate(
      firstNonEmpty(
        offer.created_at,
        offer.createdAt,
        offer.created
      )
    ),

    updatedAt: safeDate(
      firstNonEmpty(
        offer.updated_at,
        offer.updatedAt,
        offer.updated
      )
    ),
  };
}

// ============================================================
// NORMALIZE OFFER COLLECTION
// ============================================================

function normalizeAccessOffers(rows = []) {
  if (!Array.isArray(rows)) {
    return [];
  }

  return rows
    .map((row, index) =>
      normalizeAccessOffer(row, index)
    )
    .filter(Boolean);
}

// ============================================================
// REMOVE DUPLICATE OFFERS
// ============================================================

function deduplicateOffers(offers = []) {
  const seen = new Set();
  const results = [];

  for (const offer of offers) {
    if (!offer) {
      continue;
    }

    const key = normalizeString(
      offer.accessOfferId ||
      offer.offerKey ||
      offer.offer_key ||
      offer.id
    ) || [
      normalizeLower(offer.merchantName),
      normalizeLower(offer.title),
    ].join("|");

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    results.push(offer);
  }

  return results;
}

// ============================================================
// MEMBER IDENTITY
// ============================================================
//
// Member identities must originate from authenticated
// server-side member records.
//
// Preserve the exact identifier capitalization.
//
// ============================================================

function normalizeProviderMemberKey(value) {
  if (!validIdentifier(value, 64)) {
    return "";
  }

  return String(value);
}

function resolveAccessOffersMemberKey(
  member = {},
  {
    allowCustomerIdentifier = true,
  } = {}
) {
  const keys = [
    member?.access_member_key,
    member?.accessMemberKey,
    member?.member_key,
    member?.memberKey,
  ];

  const identifiers = [
    member?.access_member_identifier,
    member?.accessMemberIdentifier,
    member?.member_customer_identifier,
    member?.memberCustomerIdentifier,
  ];

  const present = value =>
    value !== undefined &&
    value !== null &&
    value !== "";

  if (
    !allowCustomerIdentifier &&
    !keys.some(present)
  ) {
    return "";
  }

  const values = [
    ...keys,
    ...identifiers,
  ].filter(present);

  if (!values.length) {
    return "";
  }

  const normalized = values.map(
    normalizeProviderMemberKey
  );

  if (normalized.some(value => !value)) {
    return "";
  }

  if (new Set(normalized).size !== 1) {
    return "";
  }

  return normalized[0];
}

// ============================================================
// BUILD MEMBER-SPECIFIC QUERY
// ============================================================

function buildAccessOffersQuery(options = {}) {
  const memberKey = resolveAccessOffersMemberKey(
    isObject(options.member)
      ? options.member
      : options,

    {
      allowCustomerIdentifier:
        options.requireProviderMemberKey !== true,
    }
  );

  if (!memberKey) {
    throw createAccessError(
      "ACCESS_OFFERS_MEMBER_KEY_REQUIRED",
      "The Access membership identity is missing or inconsistent.",
      409
    );
  }

  const query = {
    member_key: memberKey,
    sanitize_html: true,
    all_offers: true,
  };

  const search = normalizeString(
    options.search || options.query
  );

  const category = normalizeString(
    options.category || options.category_key
  );

  const postalCode = normalizeString(
    options.postalCode || options.postal_code
  );

  if (search) {
    query.query = search;
  }

  if (category) {
    query.category_key = category;
  }

  if (postalCode) {
    query.postal_code = postalCode;
  }

  const latitude = nullableCoordinate(
    options.latitude,
    -90,
    90
  );

  const longitude = nullableCoordinate(
    options.longitude,
    -180,
    180
  );

  if (
    latitude !== null &&
    longitude !== null
  ) {
    query.lat = latitude;
    query.lon = longitude;
  }

  const radius = Number(options.radius);

  if (
    Number.isFinite(radius) &&
    radius > 0
  ) {
    query.distance = `${radius}mi`;
  }

  if (options.online !== undefined) {
    query.online = normalizeBoolean(
      options.online
    )
      ? "only"
      : "none";
  }

  return query;
}

// ============================================================
// FETCH ONE PAGE OF OFFERS
// ============================================================

async function fetchAccessOffersPage(
  options = {}
) {
  const endpoint = normalizePath(
    options.path ||
    getAccessOffersEndpointPath()
  );

  if (!validApiPath(endpoint)) {
    throw createAccessError(
      "ACCESS_OFFERS_ENDPOINT_NOT_CONFIGURED",
      "The Access Offers endpoint is invalid.",
      503
    );
  }

  const pageSize = clamp(
    positiveInteger(
      options.pageSize,
      getAccessOffersDefaultPageSize()
    ),
    1,
    MAX_PAGE_SIZE
  );

  const page = positiveInteger(
    options.page,
    1
  );

  const query = buildAccessOffersQuery(
    options
  );

  if (options.cursor) {
    query[getCursorParameterName()] =
      options.cursor;

  } else {
    query[getPageParameterName()] = page;
  }

  query[getPageSizeParameterName()] =
    pageSize;

  const result = await accessOffersRequest(
    endpoint,

    {
      method: "GET",
      query,
      timeoutMs: options.timeoutMs,
    }
  );

  const rows = extractOfferRows(result);

  const offers = normalizeAccessOffers(rows);

  const pagination =
    extractPaginationMeta(result);

  return {
    success: true,
    ok: true,

    offers,

    rawCount: rows.length,

    count: offers.length,

    pagination,

    request: {
      page,
      pageSize,
      cursor: options.cursor || null,
    },
  };
}

// ============================================================
// FETCH MEMBER CATALOG
// ============================================================

async function fetchAllAccessOffers(
  options = {}
) {
  const pageSize = clamp(
    positiveInteger(
      options.pageSize,
      getAccessOffersDefaultPageSize()
    ),
    1,
    MAX_PAGE_SIZE
  );

  const maxPages = clamp(
    positiveInteger(
      options.maxPages,
      getAccessOffersMaxPages()
    ),
    1,
    1000
  );

  let page = positiveInteger(
    options.startPage,
    1
  );

  let cursor = normalizeString(
    options.cursor
  );

  let pagesFetched = 0;

  let lastPagination = null;

  let hitSafetyLimit = false;

  const allOffers = [];

  const seenPages = new Set();

  const seenCursors = new Set();

  while (pagesFetched < maxPages) {
    if (cursor) {
      if (seenCursors.has(cursor)) {
        hitSafetyLimit = true;
        break;
      }

      seenCursors.add(cursor);

    } else {
      if (seenPages.has(page)) {
        hitSafetyLimit = true;
        break;
      }

      seenPages.add(page);
    }

    const result = await fetchAccessOffersPage({
      ...options,

      page,

      cursor: cursor || undefined,

      pageSize,
    });

    pagesFetched += 1;

    allOffers.push(...result.offers);

    lastPagination = result.pagination;

    if (
      result.rawCount === 0 ||
      result.pagination.hasMore === false
    ) {
      break;
    }

    if (result.pagination.nextCursor) {
      cursor = result.pagination.nextCursor;

    } else if (result.pagination.nextPage) {
      page = result.pagination.nextPage;
      cursor = "";

    } else if (
      result.pagination.totalPages &&
      result.pagination.page
    ) {
      if (
        result.pagination.page >=
        result.pagination.totalPages
      ) {
        break;
      }

      page = result.pagination.page + 1;

      cursor = "";

    } else {
      if (
        result.rawCount < pageSize &&
        result.pagination.hasMore !== true
      ) {
        break;
      }

      page += 1;

      cursor = "";
    }

    if (pagesFetched >= maxPages) {
      hitSafetyLimit = true;
    }
  }

  const offers = deduplicateOffers(
    allOffers
  );

  return {
    success: true,
    ok: true,

    offers,

    count: offers.length,

    pagesFetched,

    pageSize,

    hitSafetyLimit,

    pagination: lastPagination,
  };
}

// ============================================================
// FETCH INDIVIDUAL OFFER
// ============================================================

async function fetchAccessOfferById(
  offerId,
  options = {}
) {
  if (!validIdentifier(offerId)) {
    throw createAccessError(
      "ACCESS_OFFER_ID_INVALID",
      "A valid offer ID is required.",
      400
    );
  }

  const requestedId = String(offerId);

  const path = normalizePath(
    options.path ||
    buildAccessOfferDetailPath(requestedId)
  );

  const query = buildAccessOffersQuery(
    options
  );

  // Retain catalog lookup support when an individual
  // detail endpoint has not been configured.

  if (!path) {
    const result = await accessOffersRequest(
      getAccessOffersEndpointPath(),

      {
        method: "GET",

        query: {
          ...query,

          offer_key: requestedId,

          [getPageParameterName()]: 1,

          [getPageSizeParameterName()]:
            MAX_PAGE_SIZE,
        },

        timeoutMs: options.timeoutMs,
      }
    );

    const offers = normalizeAccessOffers(
      extractOfferRows(result)
    );

    const matchingOffer = offers.find(
      offer =>
        offer.accessOfferId === requestedId
    );

    if (!matchingOffer) {
      throw createAccessError(
        "ACCESS_OFFER_NOT_FOUND",
        "The requested offer could not be verified in the returned catalog.",
        404
      );
    }

    return {
      success: true,
      ok: true,
      offer: matchingOffer,
    };
  }

  const result = await accessOffersRequest(
    path,

    {
      method: "GET",
      query,
      timeoutMs: options.timeoutMs,
    }
  );

  const data = unwrapAccessResponse(result);

  const rawOffer = isObject(data.offer)
    ? data.offer
    : isObject(data.data?.offer)
      ? data.data.offer
      : isObject(data.data)
        ? data.data
        : data;

  const offer = normalizeAccessOffer(
    rawOffer,
    0
  );

  if (
    !offer ||
    offer.accessOfferId !== requestedId
  ) {
    throw createAccessError(
      "ACCESS_OFFER_ID_MISMATCH",
      "The requested offer could not be verified.",
      502
    );
  }

  return {
    success: true,
    ok: true,
    offer,
  };
}

// ============================================================
// FILTER OFFERS
// ============================================================

function filterAccessOffers(
  offers = [],
  options = {}
) {
  let results = Array.isArray(offers)
    ? offers.filter(Boolean)
    : [];

  const search = normalizeLower(
    options.search
  );

  if (search) {
    results = results.filter(offer => {
      const content = [
        offer.title,
        offer.description,
        offer.discountText,
        offer.merchantName,
        offer.categoryName,

        ...(offer.categories || []).map(
          category => category.name
        ),

        ...(offer.locations || []).flatMap(
          location => [
            location.name,
            location.city,
            location.state,
            location.postalCode,
            location.fullAddress,
          ]
        ),
      ]
        .map(normalizeLower)
        .join(" ");

      return content.includes(search);
    });
  }

  const category = normalizeLower(
    options.category
  );

  if (category) {
    results = results.filter(offer =>
      (offer.categories || []).some(item =>
        normalizeLower(item.name) === category ||
        normalizeLower(item.slug) === category ||
        normalizeLower(item.id) === category
      )
    );
  }

  for (const key of [
    "online",
    "local",
    "featured",
    "active",
  ]) {
    if (
      options[key] === undefined ||
      options[key] === null
    ) {
      continue;
    }

    const expected = normalizeBoolean(
      options[key],
      key === "active"
    );

    results = results.filter(
      offer => Boolean(offer[key]) === expected
    );
  }

  return results;
}

// ============================================================
// BUILD CATEGORY COLLECTION
// ============================================================

function buildAccessOfferCategories(
  offers = []
) {
  const map = new Map();

  for (const offer of offers) {
    for (const category of offer.categories || []) {
      const key = normalizeString(
        category.id ||
        category.slug ||
        category.name
      );

      if (!key) {
        continue;
      }

      if (!map.has(key)) {
        map.set(key, {
          ...category,
          count: 0,
        });
      }

      map.get(key).count += 1;
    }
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      normalizeString(a.name).localeCompare(
        normalizeString(b.name)
      )
  );
}

// ============================================================
// BUILD MERCHANT COLLECTION
// ============================================================

function buildAccessMerchants(offers = []) {
  const map = new Map();

  for (const offer of offers) {
    const merchant = offer.merchant;

    if (!merchant?.name) {
      continue;
    }

    const key =
      normalizeString(merchant.id) ||
      normalizeLower(merchant.name);

    if (!map.has(key)) {
      map.set(key, {
        ...merchant,
        offerCount: 0,
      });
    }

    map.get(key).offerCount += 1;
  }

  return Array.from(map.values());
}

// ============================================================
// SANITIZE MEMBER PORTAL OFFER
// ============================================================
//
// Redemption material must be issued through the authenticated
// redemption endpoint.
//
// Catalog responses must not expose raw API credentials,
// promotional codes, claim URLs or barcode values.
//
// ============================================================

function sanitizeAccessOfferForPortal(offer) {
  if (!offer) {
    return null;
  }

  const redemption = offer.redemption || {};

  return {
    id: offer.id,

    accessOfferId: offer.accessOfferId,

    offerKey:
      offer.offerKey ||
      offer.accessOfferId,

    offer_key:
      offer.offer_key ||
      offer.accessOfferId,

    title: offer.title,

    description: offer.description,

    shortDescription:
      offer.shortDescription || null,

    merchantDescription:
      offer.merchantDescription || null,

    discountText: offer.discountText,

    savingsText: offer.savingsText,

    merchantName: offer.merchantName,

    businessName:
      offer.businessName ||
      offer.merchantName,

    merchant: offer.merchant,

    category: offer.category,

    categories: offer.categories,

    categoryName:
      offer.categoryName ||
      offer.category?.name ||
      null,

    locations: offer.locations,

    image: offer.image,

    images: offer.images,

    logo: offer.logo,

    featured: offer.featured,

    online: offer.online,

    local: offer.local,

    national: offer.national === true,

    active: offer.active,

    status: offer.status,

    terms: offer.terms,

    redemption: {
      types: Array.isArray(redemption.types)
        ? redemption.types
        : [],

      method:
        redemption.method || null,

      instructions:
        redemption.instructions || null,

      instructionsByType: (
        Array.isArray(
          redemption.instructionsByType
        )
          ? redemption.instructionsByType
          : []
      ).map(({
        type,
        label,
        instructions,
      }) => ({
        type,
        label,
        instructions,
      })),

      requiresClaim: Boolean(
        offer.requiresClaim
      ),

      hasOnlineUrl:
        Boolean(redemption.onlineUrl) ||
        redemption.hasOnlineUrl === true,

      hasCode:
        Boolean(redemption.code) ||
        redemption.hasCode === true,

      hasBarcode:
        Boolean(redemption.barcode) ||
        redemption.hasBarcode === true,

      hasQrCode:
        Boolean(redemption.qrCode) ||
        redemption.hasQrCode === true,
    },

    redeemable: Boolean(offer.redeemable),

    requiresClaim: Boolean(
      offer.requiresClaim
    ),

    startsAt: offer.startsAt,

    expiresAt: offer.expiresAt,

    createdAt: offer.createdAt,

    updatedAt: offer.updatedAt,
  };
}

// ============================================================
// BUILD MEMBER-SPECIFIC PORTAL CATALOG
// ============================================================

function buildPortalAccessCatalog(offers = []) {
  const clean = deduplicateOffers(offers)
    .filter(offer =>
      offer.active !== false
    )
    .map(sanitizeAccessOfferForPortal)
    .filter(Boolean);

  return {
    offers: clean,

    count: clean.length,

    categories:
      buildAccessOfferCategories(clean),

    merchants:
      buildAccessMerchants(clean),
  };
}

// ============================================================
// NAMED EXPORTS
// ============================================================

export {
  DEFAULT_ACCESS_ENVIRONMENT,
  DEFAULT_STAGE_BASE_URL,
  DEFAULT_PRODUCTION_BASE_URL,
  DEFAULT_OFFERS_ENDPOINT_PATH,

  DEFAULT_ORGANIZATION_CUSTOMER_IDENTIFIER,
  DEFAULT_PROGRAM_CUSTOMER_IDENTIFIER,

  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  DEFAULT_MAX_PAGES,

  normalizeString,
  normalizeEmail,
  normalizeBoolean,
  normalizeNumber,
  centsToDollars,
  safeJsonStringify,

  getAccessOffersEnvironment,
  isAccessOffersProduction,
  isAccessOffersStage,

  getAccessOffersBaseUrl,
  getAccessOffersEndpointPath,
  getAccessOffersUrl,
  getAccessOffersToken,
  hasAccessOffersToken,

  getOrganizationCustomerIdentifier,
  getProgramCustomerIdentifier,

  getAccessOfferDetailPathTemplate,
  buildAccessOfferDetailPath,

  getAccessOffersDefaultPageSize,
  getAccessOffersMaxPages,

  getAccessOffersConfigForDebug,
  validateAccessOffersConfiguration,
  getAccessOffersIntegrationStatus,

  getAccessOffersHeaders,
  parseAccessOffersResponse,
  buildAccessOffersRequestUrl,
  accessOffersRequest,

  normalizeAccessLocation,
  normalizeAccessMerchant,
  normalizeCategory,
  normalizeRedemption,
  normalizeAccessOffer,
  normalizeAccessOffers,
  sanitizeAccessOfferForPortal,

  extractOfferRows,
  extractPaginationMeta,
  deduplicateOffers,

  resolveAccessOffersMemberKey,
  buildAccessOffersQuery,
  fetchAccessOffersPage,
  fetchAllAccessOffers,
  fetchAccessOfferById,

  filterAccessOffers,

  buildAccessOfferCategories,
  buildAccessMerchants,
  buildPortalAccessCatalog,
};

// ============================================================
// DEFAULT EXPORT
// ============================================================

export default {
  resolveAccessOffersMemberKey,

  fetchAccessOffersPage,
  fetchAllAccessOffers,
  fetchAccessOfferById,

  filterAccessOffers,

  buildPortalAccessCatalog,
  sanitizeAccessOfferForPortal,

  getAccessOffersIntegrationStatus,
};