// api/access/offers.js
// Card Leo Rewards — Access Offers API endpoint
// GET /api/access/offers
//
// Server-side membership verification and catalog retrieval.
// member_key must match member_customer_identifier.

import * as accessOffers from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

export function createAccessOffersHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  offersService = accessOffers,

  env = process.env,
} = {}) {
  const {
    buildPortalAccessCatalog,
    fetchAccessOffersPage,
    fetchAllAccessOffers,
    filterAccessOffers,
    getAccessOffersIntegrationStatus,
    sanitizeAccessOfferForPortal,
    validateAccessOffersConfiguration,
  } = offersService;

  // ==========================================================
  // CONFIGURATION
  // ==========================================================

  const DEFAULT_PAGE_SIZE = 100;
  const MAX_PUBLIC_PAGE_SIZE = 100;
  const DEFAULT_MAX_PAGES = 100;
  const MAX_PUBLIC_MAX_PAGES = 250;
  const DEFAULT_RESPONSE_LIMIT = 0;

  // ==========================================================
  // RESPONSE HELPERS
  // ==========================================================

  function sendJson(res, status, payload) {
    res.statusCode = status;

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Vary", "Cookie, Authorization");
    res.setHeader("X-Content-Type-Options", "nosniff");

    return res.end(JSON.stringify(payload));
  }

  function badRequest(res, message, extra = {}) {
    return sendJson(res, 400, {
      success: false,
      ok: false,
      message,
      ...extra,
    });
  }

  function unauthorized(
    res,
    message = "Please sign in to continue."
  ) {
    return sendJson(res, 401, {
      success: false,
      ok: false,
      authenticated: false,
      message,
    });
  }

  function forbidden(res, message, extra = {}) {
    return sendJson(res, 403, {
      success: false,
      ok: false,
      authenticated: true,
      message,
      ...extra,
    });
  }

  function serviceUnavailable(
    res,
    message,
    extra = {}
  ) {
    return sendJson(res, 503, {
      success: false,
      ok: false,
      message,
      ...extra,
    });
  }

  function serverError(res, message, extra = {}) {
    return sendJson(res, 500, {
      success: false,
      ok: false,
      message,
      ...extra,
    });
  }

  // ==========================================================
  // GENERAL UTILITIES
  // ==========================================================

  function isObject(value) {
    return (
      Boolean(value) &&
      typeof value === "object" &&
      !Array.isArray(value)
    );
  }

  function normalizeString(value) {
    return String(value ?? "").trim();
  }

  function normalizeEmail(value) {
    return normalizeString(value).toLowerCase();
  }

  function normalizeLower(value) {
    return normalizeString(value).toLowerCase();
  }

  function normalizeStatus(value) {
    return normalizeLower(value);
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

    const normalized = normalizeLower(value);

    if (
      ["true", "1", "yes", "y", "on"]
        .includes(normalized)
    ) {
      return true;
    }

    if (
      ["false", "0", "no", "n", "off"]
        .includes(normalized)
    ) {
      return false;
    }

    return fallback;
  }

  function normalizeInteger(
    value,
    fallback = 0
  ) {
    const parsed = Number.parseInt(
      String(value ?? ""),
      10
    );

    return Number.isFinite(parsed)
      ? parsed
      : fallback;
  }

  function normalizeNumber(
    value,
    fallback = null
  ) {
    if (
      value === undefined ||
      value === null ||
      value === ""
    ) {
      return fallback;
    }

    const parsed = Number(value);

    return Number.isFinite(parsed)
      ? parsed
      : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(
      Math.max(value, min),
      max
    );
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

  function firstValue(value) {
    return Array.isArray(value)
      ? value[0]
      : value;
  }

  // ==========================================================
  // CORRECTED ACCESS MEMBER IDENTITY
  // ==========================================================

  function getAccessCustomerIdentifier(member) {
    // Resolve the saved customer identifier.
    // The helper rejects conflicting identifiers.

    return accessOffers.resolveAccessOffersMemberKey(
      member
    );
  }

  function getStoredMemberKey(member) {
    const identifier =
      getAccessCustomerIdentifier(member);

    const storedKey = normalizeString(
      member?.access_member_key
    );

    // A separately stored key is only considered valid
    // when it matches the customer identifier.

    return storedKey && storedKey === identifier
      ? storedKey
      : "";
  }

  function validRedemptionIdentifier(value) {
    const identifier = normalizeString(value);

    return (
      Boolean(identifier) &&
      identifier.length <= 256 &&
      ![".", ".."].includes(identifier) &&
      !/[\s\x00-\x1f\x7f]/.test(identifier)
    );
  }

  // ==========================================================
  // DIRECT REDEMPTION CONFIGURATION
  // ==========================================================

  function directRedemptionReady(member) {
    if (
      !normalizeBoolean(
        env.ACCESS_REDEMPTION_ENABLED,
        false
      )
    ) {
      return false;
    }

    const path = normalizeString(
      env.ACCESS_REDEMPTION_ENDPOINT_PATH
    );

    const method = normalizeString(
      env.ACCESS_REDEMPTION_METHOD ?? "POST"
    ).toUpperCase();

    if (
      !path ||
      path === "/" ||
      !path.startsWith("/") ||
      path.startsWith("//") ||
      /[\\?#\s]/.test(path) ||
      path.split("/").some(
        (part) =>
          part === "." || part === ".."
      ) ||
      /[{}]/.test(
        path
          .replaceAll("{offer_key}", "")
          .replaceAll("{offer_id}", "")
          .replaceAll("{member_key}", "")
      ) ||
      !["POST", "PUT", "PATCH"].includes(method)
    ) {
      return false;
    }

    const memberField = normalizeString(
      env.ACCESS_REDEMPTION_MEMBER_ID_FIELD
    );

    const fields = [
      normalizeString(
        env.ACCESS_REDEMPTION_OFFER_ID_FIELD
      ),

      memberField,

      normalizeString(
        env.ACCESS_REDEMPTION_PROGRAM_FIELD
      ) || "program_customer_identifier",

      normalizeString(
        env.ACCESS_REDEMPTION_ORGANIZATION_FIELD
      ) || "organization_customer_identifier",

      normalizeString(
        env.ACCESS_REDEMPTION_LOCATION_ID_FIELD ??
          "location_id"
      ),

      normalizeString(
        env.ACCESS_REDEMPTION_TYPE_FIELD ??
          "redemption_type"
      ),
    ];

    if (
      fields.some(
        (field) =>
          !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
      ) ||
      new Set(fields).size !== fields.length
    ) {
      return false;
    }

    const supports = normalizeString(
      env.ACCESS_REDEMPTION_SUPPORTED_TYPES
    )
      .toLowerCase()
      .split(",")
      .some(
        (type) =>
          [
            "code",
            "barcode",
            "qr",
            "qrcode",
            "qr_code",
            "online",
            "onlineurl",
            "online_url",
          ].includes(type.trim())
      );

    const fieldUsesKey = [
      "member_key",
      "memberkey",
    ].includes(memberField.toLowerCase());

    const memberKey =
      accessOffers.resolveAccessOffersMemberKey(
        member
      );

    return (
      supports &&
      validRedemptionIdentifier(memberKey) &&
      (
        fieldUsesKey ||
        validRedemptionIdentifier(
          getAccessCustomerIdentifier(member)
        )
      )
    );
  }

  function canClaimOffer(
    offer,
    redemptionReady
  ) {
    return (
      redemptionReady &&
      offer.active !== false &&
      (
        !offer.startsAt ||
        Date.parse(offer.startsAt) <= Date.now()
      ) &&
      (
        !offer.expiresAt ||
        Date.parse(offer.expiresAt) > Date.now()
      ) &&
      Boolean(
        offer.redeemable ||
        offer.requiresClaim
      )
    );
  }

  // ==========================================================
  // ACCESS READINESS
  // ==========================================================

  function isAccessMemberReady(member) {
    return typeof member?.access_perks_ready ===
      "boolean"
      ? member.access_perks_ready
      : normalizeString(
          member?.access_member_status
        ).toUpperCase() === "OPEN";
  }

  // ==========================================================
  // VERIFIED MEMBER AUTHENTICATION
  // ==========================================================

  async function authenticateMember(req, res) {
    let context;

    try {
      context = await authenticate(req);
    } catch (error) {
      if (error?.status === 401) {
        return {
          member: null,
          response: unauthorized(res),
        };
      }

      return {
        member: null,

        response: serviceUnavailable(
          res,
          "Unable to verify your membership right now.",
          {
            code: "MEMBER_ACCESS_UNAVAILABLE",
          }
        ),
      };
    }

    const identity = context?.member;
    const entitlement = context?.entitlements;

    if (
      !identity?.id ||
      !isObject(entitlement) ||
      !["regular", "founder"].includes(
        entitlement.membershipType
      ) ||
      [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some(
        (key) =>
          typeof entitlement[key] !== "boolean"
      )
    ) {
      return {
        member: null,

        response: serviceUnavailable(
          res,
          "Unable to verify your membership right now.",
          {
            code: "MEMBER_ACCESS_UNAVAILABLE",
          }
        ),
      };
    }

    if (
      !entitlement.canAccessPortal ||
      !entitlement.membershipActive ||
      !entitlement.canUseBenefits ||
      (
        entitlement.membershipType === "founder" &&
        !entitlement.isLifetimeFounder
      )
    ) {
      const founder =
        entitlement.membershipType === "founder";

      const requiresPayment =
        !founder &&
        entitlement.canAccessPortal &&
        entitlement.requiresMonthlyPayment &&
        !entitlement.membershipActive;

      return {
        member: null,

        response: forbidden(
          res,
          "Your membership does not currently allow benefits access.",
          {
            requiresPayment,

            requires_payment: requiresPayment,

            redirectTo: founder
              ? "/founders.html"
              : "/login.html?payment_required=1&next=%2Fportal%2Fbenefits.html",
          }
        ),
      };
    }

    // Reload the authenticated member from Supabase.

    let row;

    try {
      const client = await getClient();

      const result = await client
        .from("signups")
        .select("*")
        .eq("id", identity.id)
        .maybeSingle();

      if (
        result.error ||
        result.data?.id !== identity.id
      ) {
        throw new Error("Member unavailable");
      }

      row = result.data;
    } catch {
      return {
        member: null,

        response: serviceUnavailable(
          res,
          "Unable to load your member account.",
          {
            code: "MEMBER_ACCESS_UNAVAILABLE",
          }
        ),
      };
    }

    // ========================================================
    // VERIFY MEMBERSHIP SNAPSHOT
    // ========================================================

    const snapshotFields = [
      "status",
      "payment_status",
      "membership_status",
      "approval_status",
      "account_status",
    ];

    const blocked = [
      "blocked",
      "banned",
      "disabled",
      "suspended",
      "paused",
      "denied",
      "rejected",
      "closed",
      "deleted",
      "fraud",
      "canceled",
      "cancelled",
    ];

    if (
      snapshotFields.some(
        (key) =>
          normalizeStatus(row[key]) !==
          normalizeStatus(identity[key])
      ) ||
      blocked.includes(
        normalizeStatus(row.account_status)
      ) ||
      getAccessCustomerIdentifier(row) !==
        getAccessCustomerIdentifier(identity) ||
      getStoredMemberKey(row) !==
        getStoredMemberKey(identity) ||
      normalizeStatus(
        row.access_member_status
      ) !==
        normalizeStatus(
          identity.access_member_status
        )
    ) {
      return {
        member: null,

        response: serviceUnavailable(
          res,
          "Your membership changed. Please try again.",
          {
            code: "MEMBER_SNAPSHOT_CHANGED",
          }
        ),
      };
    }

    const member = { ...row };

    // Lifetime founders retain their verified benefits.

    if (entitlement.isLifetimeFounder) {
      Object.assign(member, {
        status: "active",
        membership_status: "active",
        payment_status: "paid",
      });
    }

    return {
      member,
      response: null,
    };
  }

  // ==========================================================
  // SAFE MEMBER RESPONSE
  // ==========================================================

  function sanitizeMember(member) {
    return {
      id: member?.id || null,

      email: normalizeEmail(member?.email),

      firstName: normalizeString(
        member?.first_name
      ),

      lastName: normalizeString(
        member?.last_name
      ),

      fullName:
        normalizeString(member?.full_name) ||
        [
          member?.first_name,
          member?.last_name,
        ]
          .map(normalizeString)
          .filter(Boolean)
          .join(" "),

      membershipStatus: normalizeString(
        member?.membership_status
      ),

      paymentStatus: normalizeString(
        member?.payment_status
      ),

      approvalStatus: normalizeString(
        member?.approval_status
      ),

      accessMemberIdentifier:
        getAccessCustomerIdentifier(member),

      accessMemberStatus: normalizeString(
        member?.access_member_status
      ),

      accessPerksReady:
        isAccessMemberReady(member),
    };
  }

  // ==========================================================
  // QUERY OPTIONS
  // ==========================================================

  function buildQueryOptions(req) {
    const query = req.query || {};

    const mode = normalizeLower(
      firstValue(query.mode) ||
        (
          normalizeBoolean(
            firstValue(query.all),
            true
          )
            ? "all"
            : "page"
        )
    );

    return {
      mode: mode === "page"
        ? "page"
        : "all",

      page: clamp(
        normalizeInteger(
          firstValue(query.page),
          1
        ),
        1,
        100000
      ),

      pageSize: clamp(
        normalizeInteger(
          firstValue(
            query.per_page ??
            query.page_size ??
            query.pageSize ??
            query.limit
          ),
          DEFAULT_PAGE_SIZE
        ),
        1,
        MAX_PUBLIC_PAGE_SIZE
      ),

      maxPages: clamp(
        normalizeInteger(
          firstValue(
            query.max_pages ??
            query.maxPages
          ),
          DEFAULT_MAX_PAGES
        ),
        1,
        MAX_PUBLIC_MAX_PAGES
      ),

      resultLimit: Math.max(
        normalizeInteger(
          firstValue(
            query.result_limit ??
            query.resultLimit ??
            query.return_limit ??
            query.returnLimit
          ),
          DEFAULT_RESPONSE_LIMIT
        ),
        0
      ),

      cursor: normalizeString(
        firstValue(query.cursor)
      ),

      search: normalizeString(
        firstValue(
          query.search ??
          query.q ??
          query.query
        )
      ),

      category: normalizeString(
        firstValue(
          query.category_key ??
          query.category
        )
      ),

      postalCode: normalizeString(
        firstValue(
          query.postal_code ??
          query.postalCode ??
          query.zip_code ??
          query.zip
        )
      ),

      latitude: normalizeNumber(
        firstValue(
          query.latitude ??
          query.lat
        ),
        null
      ),

      longitude: normalizeNumber(
        firstValue(
          query.longitude ??
          query.lng ??
          query.lon
        ),
        null
      ),

      radius: normalizeNumber(
        firstValue(query.radius),
        null
      ),

      online: query.online !== undefined
        ? normalizeBoolean(
            firstValue(query.online)
          )
        : undefined,

      local: query.local !== undefined
        ? normalizeBoolean(
            firstValue(query.local)
          )
        : undefined,

      featured: query.featured !== undefined
        ? normalizeBoolean(
            firstValue(query.featured)
          )
        : undefined,

      active: query.active !== undefined
        ? normalizeBoolean(
            firstValue(query.active),
            true
          )
        : true,
    };
  }

  // ==========================================================
  // VALIDATE QUERY OPTIONS
  // ==========================================================

  function validateQueryOptions(options) {
    if (
      options.latitude !== null &&
      (
        options.latitude < -90 ||
        options.latitude > 90
      )
    ) {
      return "Latitude must be between -90 and 90.";
    }

    if (
      options.longitude !== null &&
      (
        options.longitude < -180 ||
        options.longitude > 180
      )
    ) {
      return "Longitude must be between -180 and 180.";
    }

    if (
      (options.latitude === null) !==
      (options.longitude === null)
    ) {
      return "Provide both latitude and longitude, or use a ZIP code.";
    }

    if (
      options.radius !== null &&
      options.radius <= 0
    ) {
      return "Radius must be greater than zero.";
    }

    return "";
  }

  // ==========================================================
  // CORRECTED PROVIDER OPTIONS
  // ==========================================================

  function buildAccessFetchOptions(
    options,
    memberKey
  ) {
    return {
      page: options.page,

      pageSize: options.pageSize,

      maxPages: options.maxPages,

      cursor:
        options.cursor || undefined,

      search:
        options.search || undefined,

      category:
        options.category || undefined,

      latitude:
        options.latitude ?? undefined,

      longitude:
        options.longitude ?? undefined,

      radius:
        options.radius ?? undefined,

      online: options.online,

      featured: options.featured,

      // IMPORTANT
      // This identifier comes from the verified database
      // member. Never accept it from request parameters.

      member_customer_identifier: memberKey,

      memberKey,

      member_key: memberKey,

      postalCode:
        options.postalCode || undefined,

      postal_code:
        options.postalCode || undefined,
    };
  }

  // ==========================================================
  // PORTAL FILTERS
  // ==========================================================

  function applyPortalFilters(
    offers,
    options
  ) {
    return filterAccessOffers(offers, {
      search: options.search,

      category: options.category,

      online: options.online,

      local: options.local,

      featured: options.featured,

      active: options.active,
    });
  }

  function limitOffers(
    offers,
    limit
  ) {
    return limit > 0
      ? offers.slice(0, limit)
      : offers;
  }

  // ==========================================================
  // FORMAT COMPLETE OFFER DETAILS
  // ==========================================================

  function formatCatalogOffer(
    offer,
    redemptionReady
  ) {
    if (!offer) {
      return null;
    }

    const merchantName = normalizeString(
      offer.businessName ||
      offer.merchantName ||
      offer.merchant?.name
    );

    const locations = (
      Array.isArray(offer.locations)
        ? offer.locations
        : []
    ).map((location) => {
      const address1 = normalizeString(
        location.address1 ||
        location.address
      );

      const address2 = normalizeString(
        location.address2
      );

      const city = normalizeString(
        location.city
      );

      const state = normalizeString(
        location.state
      );

      const postalCode = normalizeString(
        location.postalCode ||
        location.postal_code
      );

      const country = normalizeString(
        location.country
      );

      return {
        ...location,

        address: address1,

        address1,
        address2,
        city,
        state,

        postalCode,

        postal_code: postalCode,

        country,

        fullAddress:
          normalizeString(location.fullAddress) ||
          [
            address1,
            address2,
            city,
            state,
            postalCode,
            country,
          ]
            .filter(Boolean)
            .join(", "),
      };
    });

    const redemption =
      offer.redemption || {};

    return {
      ...offer,

      businessName: merchantName,

      merchantName,

      storeName: merchantName,

      merchant: {
        ...offer.merchant,

        name: merchantName,

        locations,
      },

      locations,

      redemptionInstructions:
        redemption.instructions || null,

      redemptionMethod:
        redemption.method || null,

      redemptionTypes:
        redemption.types || [],

      redemption: {
        ...redemption,

        instructionsByType:
          redemption.instructionsByType || [],
      },

      claimable: canClaimOffer(
        offer,
        redemptionReady
      ),

      detailsUrl: offer.offerKey
        ? `/portal/offer.html?offer_key=${encodeURIComponent(
            offer.offerKey
          )}`
        : null,
    };
  }

  // ==========================================================
  // SANITIZE OFFERS FOR PORTAL
  // ==========================================================

  function sanitizeOffers(
    offers,
    redemptionReady
  ) {
    return offers
      .map(sanitizeAccessOfferForPortal)
      .filter(Boolean)
      .map(
        (offer) =>
          formatCatalogOffer(
            offer,
            redemptionReady
          )
      );
  }

  // ==========================================================
  // LOAD SINGLE PAGE
  // ==========================================================

  async function loadSinglePage(
    options,
    memberKey,
    redemptionReady
  ) {
    const result = await fetchAccessOffersPage(
      buildAccessFetchOptions(
        options,
        memberKey
      )
    );

    const rawOffers = Array.isArray(
      result.offers
    )
      ? result.offers
      : [];

    const filteredOffers = applyPortalFilters(
      rawOffers,
      options
    );

    const safeOffers = sanitizeOffers(
      filteredOffers,
      redemptionReady
    );

    const catalog =
      buildPortalAccessCatalog(filteredOffers);

    const offers = limitOffers(
      safeOffers,
      options.resultLimit
    );

    return {
      mode: "page",

      categories:
        catalog.categories || [],

      merchants:
        catalog.merchants || [],

      offers,

      count: offers.length,

      fullFilteredCount:
        safeOffers.length,

      rawCatalogCount:
        rawOffers.length,

      totalCatalogCount:
        result.pagination?.total ??
        result.pagination?.total_results ??
        null,

      pagesFetched: 1,

      page:
        result.pagination?.page ??
        options.page,

      pageSize:
        options.pageSize,

      pagination:
        result.pagination || null,

      hitSafetyLimit: false,
    };
  }

  // ==========================================================
  // LOAD COMPLETE CATALOG
  // ==========================================================

  async function loadFullCatalog(
    options,
    memberKey,
    redemptionReady
  ) {
    const result = await fetchAllAccessOffers(
      buildAccessFetchOptions(
        options,
        memberKey
      )
    );

    const rawOffers = Array.isArray(
      result.offers
    )
      ? result.offers
      : [];

    const filteredOffers = applyPortalFilters(
      rawOffers,
      options
    );

    const catalog = buildPortalAccessCatalog(
      filteredOffers
    );

    const safeOffers = Array.isArray(
      catalog.offers
    )
      ? catalog.offers.map(
          (offer) =>
            formatCatalogOffer(
              offer,
              redemptionReady
            )
        )
      : [];

    const offers = limitOffers(
      safeOffers,
      options.resultLimit
    );

    return {
      mode: "all",

      offers,

      count: offers.length,

      fullFilteredCount:
        safeOffers.length,

      rawCatalogCount:
        rawOffers.length,

      categories:
        catalog.categories || [],

      merchants:
        catalog.merchants || [],

      pagesFetched:
        result.pagesFetched,

      pageSize:
        result.pageSize ??
        options.pageSize,

      hitSafetyLimit:
        Boolean(result.hitSafetyLimit),

      pagination:
        result.pagination || null,
    };
  }

  // ==========================================================
  // MAIN API HANDLER
  // ==========================================================

  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendJson(res, 405, {
        success: false,

        ok: false,

        message:
          "Method not allowed. Use GET.",
      });
    }

    try {
      // ======================================================
      // AUTHENTICATE MEMBER
      // ======================================================

      const {
        member,
        response,
      } = await authenticateMember(
        req,
        res
      );

      if (!member) {
        return response;
      }

      // ======================================================
      // VALIDATE QUERY
      // ======================================================

      const options =
        buildQueryOptions(req);

      const queryError =
        validateQueryOptions(options);

      if (queryError) {
        return badRequest(
          res,
          queryError,
          {
            code:
              "ACCESS_OFFERS_QUERY_INVALID",
          }
        );
      }

      // ======================================================
      // VALIDATE ACCESS OFFERS CONFIGURATION
      // ======================================================

      const validation =
        validateAccessOffersConfiguration();

      if (!validation.valid) {
        return serviceUnavailable(
          res,
          "Access Offers API is not fully configured yet.",
          {
            code:
              "ACCESS_OFFERS_CONFIGURATION_REQUIRED",

            nextStep:
              "Check the approved Access Offers configuration in Vercel.",
          }
        );
      }

      // ======================================================
      // CHECK ACCESS MEMBER STATUS
      // ======================================================

      const accessMemberStatus =
        normalizeString(
          member.access_member_status
        ).toUpperCase();

      if (
        [
          "SUSPEND",
          "SUSPENDED",
          "CLOSED",
          "INACTIVE",
          "DISABLED",
        ].includes(accessMemberStatus)
      ) {
        return forbidden(
          res,
          "Your Access Perks membership is suspended or inactive. Please contact Card Leo support.",
          {
            code:
              "ACCESS_MEMBER_SUSPENDED",

            member:
              sanitizeMember(member),

            access: {
              ready: false,

              catalog_ready: false,

              perks_ready: false,

              benefits_ready: false,

              perksReady: false,

              memberStatus:
                accessMemberStatus,

              syncedAt: safeDate(
                member.access_synced_at
              ),

              syncEndpoint:
                "/api/access/sync-member",
            },
          }
        );
      }

      // ======================================================
      // RESOLVE VERIFIED CUSTOMER IDENTIFIER
      // ======================================================

      const memberKey =
        accessOffers.resolveAccessOffersMemberKey(
          member
        );

      const providerMemberKey =
        getStoredMemberKey(member);

      if (!memberKey) {
        return forbidden(
          res,
          "Your Card Leo account is missing its Access membership identity. Please contact Card Leo support.",
          {
            code:
              "ACCESS_MEMBER_IDENTIFIER_MISSING",

            member:
              sanitizeMember(member),

            access: {
              ready: false,

              catalog_ready: false,

              perks_ready: false,

              benefits_ready: false,

              syncEndpoint:
                "/api/access/sync-member",
            },
          }
        );
      }

      // ======================================================
      // VERIFY REDEMPTION CONFIGURATION
      // ======================================================

      const redemptionReady =
        directRedemptionReady(member);

      // ======================================================
      // LOAD ACCESS BENEFITS
      // ======================================================

      const catalog =
        options.mode === "page"
          ? await loadSinglePage(
              options,
              memberKey,
              redemptionReady
            )
          : await loadFullCatalog(
              options,
              memberKey,
              redemptionReady
            );

      const integrationStatus =
        getAccessOffersIntegrationStatus();

      const safeMember =
        sanitizeMember(member);

      // ======================================================
      // SUCCESS RESPONSE
      // ======================================================

      return sendJson(res, 200, {
        success: true,

        ok: true,

        authenticated: true,

        message: catalog.hitSafetyLimit
          ? `Loaded ${catalog.count} Card Leo benefit offers. Additional offers may remain beyond the configured pagination limit.`
          : `Loaded ${catalog.count} Card Leo benefit offers from Access.`,

        member: safeMember,

        access: {
          ready: true,

          perksReady: true,

          catalogReady: true,

          catalog_ready: true,

          perks_ready: true,

          benefits_ready: true,

          memberStatus:
            isAccessMemberReady(member)
              ? normalizeString(
                  member.access_member_status
                ) || "OPEN"
              : "catalog_ready",

          memberIdentifier:
            safeMember.accessMemberIdentifier,

          member_identifier:
            safeMember.accessMemberIdentifier,

          memberKeyAvailable:
            Boolean(providerMemberKey),

          directRedemptionReady:
            redemptionReady,

          amtMemberStatus:
            normalizeString(
              member.access_member_status
            ) || "pending",

          amtPerksReady:
            safeMember.accessPerksReady,

          syncedAt: safeDate(
            member.access_synced_at
          ),

          environment:
            integrationStatus.environment,
        },

        catalog: {
          loaded: true,

          ready: true,

          mode:
            catalog.mode,

          count:
            catalog.count,

          fullFilteredCount:
            catalog.fullFilteredCount ??
            catalog.count,

          rawCatalogCount:
            catalog.rawCatalogCount ??
            catalog.totalCatalogCount ??
            null,

          totalCatalogCount:
            catalog.totalCatalogCount ??
            null,

          pagesFetched:
            catalog.pagesFetched,

          pageSize:
            catalog.pageSize,

          hitSafetyLimit:
            catalog.hitSafetyLimit,

          pagination:
            catalog.pagination,

          categories:
            catalog.categories || [],

          merchants:
            catalog.merchants || [],
        },

        filters: {
          search:
            options.search || "",

          category:
            options.category || "",

          postalCode:
            options.postalCode || "",

          online:
            options.online ?? null,

          local:
            options.local ?? null,

          featured:
            options.featured ?? null,

          active:
            options.active,

          latitude:
            options.latitude,

          longitude:
            options.longitude,

          radius:
            options.radius,

          resultLimit:
            options.resultLimit || null,
        },

        offers:
          catalog.offers,

        benefits:
          catalog.offers,

        links: {
          syncMember:
            "/api/access/sync-member",

          offers:
            "/api/access/offers",

          offer:
            "/api/access/offer",

          redeemOffer:
            "/api/access/redeem-offer",

          sso:
            "/api/access/sso",

          portalBenefits:
            "/portal/benefits.html",
        },

        fetchedAt:
          new Date().toISOString(),
      });

    } catch (error) {
      // ======================================================
      // SAFE ERROR DIAGNOSTICS
      // ======================================================

      const providerStatus =
        Number(error?.status);

      console.error(
        "Card Leo Access offers error:",
        {
          code:
            normalizeString(error?.code) ||
            "ACCESS_OFFERS_REQUEST_FAILED",

          status:
            Number.isFinite(providerStatus)
              ? providerStatus
              : null,
        }
      );

      if (
        Number.isInteger(providerStatus) &&
        providerStatus >= 400 &&
        providerStatus <= 599
      ) {
        const responseStatus =
          providerStatus === 429
            ? 429
            : providerStatus === 504
              ? 504
              : 502;

        const message =
          providerStatus === 401 ||
          providerStatus === 403

            ? "Access did not authorize the catalog request. Card Leo support must verify the Access token, environment, program access, and member record."

            : providerStatus === 404

              ? "Access could not find the requested catalog resource. Card Leo support must verify the Offers endpoint and member record in the selected environment."

              : providerStatus === 429

                ? "Access is receiving too many requests. Please try again shortly."

                : "Access could not complete the benefits request. Please try again.";

        return sendJson(
          res,
          responseStatus,
          {
            success: false,

            ok: false,

            message,

            code:
              "ACCESS_OFFERS_REQUEST_FAILED",

            access: {
              ready: false,

              catalog_ready: false,

              perks_ready: false,

              benefits_ready: false,

              catalogReady: false,

              status:
                providerStatus,
            },
          }
        );
      }

      return serverError(
        res,
        "Unable to load Card Leo benefits right now.",
        {
          code:
            "ACCESS_OFFERS_FAILED",
        }
      );
    }
  };
}

export default createAccessOffersHandler();