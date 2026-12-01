/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 100 — MEMBER BENEFITS INTEGRATION TESTS
 * ============================================================================
 *
 * File: tests/benefits.test.mjs
 *
 * Run:
 * node --test tests/benefits.test.mjs
 *
 * ============================================================================
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  createBenefitsHandler,
} from "../api/portal/benefits.js";

import * as realOffers from "../lib/access-offers.js";

import {
  createMemberEntitlements,
} from "../lib/member-entitlements.js";

// ============================================================================
// TEST CONFIGURATION
// ============================================================================

const uid = (number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const owner = uid(1);

const now = Date.parse(
  "2026-11-26T23:30:00Z"
);

const token = "a".repeat(64);

// ============================================================================
// TEST FIXTURE
// ============================================================================

function fixture() {
  const s = {
    member: {
      id: owner,
      portal_user_id: uid(2),

      email: "member@test.invalid",

      first_name: "Test",
      last_name: "Member",

      state: "FL",

      status: "active",
      membership_status: "active",
      payment_status: "paid",

      session_token: token,

      session_expires_at:
        "2026-11-27T23:30:00Z",

      password_hash: "PRIVATE_HASH",

      stripe_customer_id: "cus_private",

      notes: "PRIVATE_NOTES",

      access_last_response: {
        api_key: "PRIVATE_ACCESS",
      },

      access_member_identifier:
        "CLRpermanent",

      access_member_status: "OPEN",

      access_perks_ready: true,

      access_synced_at:
        "2026-11-26T21:00:00Z",

      email_verified: true,

      created_at:
        "2026-11-01T00:00:00Z",
    },

    founder: null,
    payment: null,
    reservation: null,

    cards: [
      {
        id: uid(7),
        member_id: owner,

        card_status: "active",
        card_type: "virtual",

        last_four: "1234",

        allowance_balance_cents: 1200,

        total_allowance_loaded_cents: 4000,

        provider_token: "PRIVATE_CARD",

        pan: "PRIVATE_PAN",
      },
    ],

    errorTable: null,

    allowanceError: false,
    poolError: false,
    authError: false,

    calls: [],

    allowanceOwner: owner,
    poolOwner: owner,
  };

  // ==========================================================================
  // MOCK SUPABASE CLIENT
  // ==========================================================================

  const client = {
    auth: {
      getUser: async () => {
        if (s.authError) {
          return {
            error: {
              status: 401,
              message: "PRIVATE_AUTH",
            },
          };
        }

        return {
          data: {
            user: {
              id: uid(2),

              email_confirmed_at:
                "2026-11-01",
            },
          },
        };
      },
    },

    from(table) {
      const filters = [];

      let single = false;

      const query = {
        select() {
          return query;
        },

        eq(key, value) {
          filters.push([
            key,
            value,
          ]);

          return query;
        },

        limit() {
          return query;
        },

        maybeSingle() {
          single = true;

          return query;
        },

        in() {
          return query;
        },

        order() {
          return query;
        },

        abortSignal() {
          return query;
        },

        then(resolve, reject) {
          return Promise.resolve()
            .then(() => {
              s.calls.push({
                table,
                filters,
              });

              if (s.errorTable === table) {
                return {
                  data: null,

                  error: {
                    message:
                      "PRIVATE_DATABASE",
                  },
                };
              }

              let rows;

              switch (table) {
                case "signups":
                  rows = [s.member];
                  break;

                case "clr_founder_memberships":
                  rows = [s.founder];
                  break;

                case "clr_payments":
                  rows = [s.payment];
                  break;

                case "clr_founder_reservations":
                  rows = [s.reservation];
                  break;

                case "member_cards":
                  rows = s.cards;
                  break;

                case "member_allowances":
                  rows = [
                    {
                      member_id: owner,
                      available_balance_cents: 1200,
                      approved_waiting_cents: 200,
                    },
                  ];
                  break;

                default:
                  rows = [];
              }

              rows = rows
                .filter(Boolean)
                .filter((row) =>
                  filters.every(
                    ([key, value]) =>
                      row[key] === value
                  )
                );

              return {
                data: single
                  ? rows[0]
                    ? structuredClone(rows[0])
                    : null
                  : structuredClone(rows),

                error: null,
              };
            })
            .then(resolve, reject);
        },
      };

      return query;
    },
  };

  // ==========================================================================
  // VERIFIED MEMBER ENTITLEMENTS
  // ==========================================================================

  const members = createMemberEntitlements({
    getClient: async () => client,

    now: () => now,
  });

  // ==========================================================================
  // MOCK ACCESS PERKS CATALOG
  // ==========================================================================

  s.catalogCalls = [];

  s.offers = [
    {
      id: "offer-1",

      accessOfferId:
        "offer-1",

      offerKey:
        "offer-1",

      title:
        "20% off online orders",

      description:
        "Save on eligible pizza orders.",

      merchantName:
        "Example Pizza",

      merchant: {
        id: "merchant-1",

        name:
          "Example Pizza",

        logo:
          "https://example.invalid/logo.png",
      },

      logo:
        "https://example.invalid/logo.png",

      active: true,
      local: true,
      online: true,

      category: {
        id: "dining",
        name: "Dining",
        slug: "dining",
      },

      categories: [
        {
          id: "dining",
          name: "Dining",
          slug: "dining",
        },
      ],

      terms:
        "Valid at participating locations. Excludes delivery fees.",

      locations: [
        {
          address1:
            "123 Main Street",

          address2:
            "Suite 2",

          city:
            "Miami",

          state:
            "FL",

          postalCode:
            "33101",

          country:
            "US",
        },
      ],

      redemption: {
        method:
          "code",

        instructions:
          "Choose an eligible location and follow the checkout instructions.",

        code:
          "PRIVATE_REDEMPTION_CODE",

        onlineUrl:
          "https://example.invalid/PRIVATE_URL",
      },

      redeemable:
        true,
    },
  ];

  const accessOffers = {
    ...realOffers,

    validateAccessOffersConfiguration: () => ({
      valid: true,
    }),

    getAccessOffersIntegrationStatus: () => ({
      environment: "stage",
    }),

    fetchAllAccessOffers: async (options) => {
      s.catalogCalls.push(options);

      if (s.catalogError) {
        throw Object.assign(
          new Error("PRIVATE_PROVIDER_PAYLOAD"),
          {
            status: 503,
          }
        );
      }

      return {
        offers: s.offers,

        pagesFetched: 1,

        pageSize: 100,

        hitSafetyLimit:
          s.hitSafetyLimit === true,
      };
    },
  };

  // ==========================================================================
  // API HANDLER DEPENDENCIES
  // ==========================================================================

  const options = {
    accessOffers,

    authenticate: (req) =>
      members.getAuthenticatedMember(req),

    getClient: async () =>
      client,

    now: () =>
      now,

    getAllowance: async () => {
      if (s.allowanceError) {
        throw new Error("PRIVATE_ALLOWANCE");
      }

      return {
        memberId:
          s.allowanceOwner,

        balanceAvailable: true,

        availableBalanceCents: 1200,

        approvedWaitingCents: 200,

        processingCents: 0,

        lifetimeLoadedCents: 4000,

        lifetimeSpentCents: 2800,
      };
    },

    getPool: async () => {
      if (s.poolError) {
        throw new Error("PRIVATE_POOL");
      }

      return {
        contributed: true,

        contributionCount: 2,

        contributionCents: 400,

        transaction: {
          memberId:
            s.poolOwner,

          processedAt:
            "2026-11-10T14:00:00Z",
        },
      };
    },
  };

  return {
    s,

    options,

    handler:
      createBenefitsHandler(options),
  };
}

// ============================================================================
// MOCK API REQUEST
// ============================================================================

function request() {
  const session = Buffer.from(
    JSON.stringify({
      signup_id: owner,
      token,
    })
  ).toString("base64url");

  return {
    method: "GET",

    headers: {
      cookie:
        `cardleo_session=${session}; ` +
        `cardleo_session_token=${token}`,
    },
  };
}

// ============================================================================
// MOCK API RESPONSE
// ============================================================================

async function call(fixture, extra = {}) {
  const res = {
    headers: {},

    getHeader(key) {
      return this.headers[key];
    },

    setHeader(key, value) {
      this.headers[key] = value;
    },

    status(number) {
      this.statusCode = number;

      return this;
    },

    json(value) {
      this.body = value;

      return this;
    },
  };

  await fixture.handler(
    {
      ...request(),
      ...extra,
    },

    res
  );

  return res;
}

// ============================================================================
// LIFETIME FOUNDER TEST FIXTURE
// ============================================================================

function founder(f) {
  Object.assign(
    f.s.member,
    {
      status: "pending",

      payment_status:
        "unpaid",

      membership_status:
        "payment_pending",
    }
  );

  f.s.founder = {
    signup_id: owner,

    payment_id:
      uid(3),

    reservation_id:
      uid(4),

    state_code:
      "FL",

    seat_number:
      12,

    status:
      "active",

    purchase_cents:
      100000,

    activated_at:
      "2026-11-01T12:30:00Z",
  };

  f.s.payment = {
    id: uid(3),

    signup_id:
      owner,

    payment_kind:
      "founder",

    status:
      "paid",

    currency:
      "usd",

    expected_cents:
      100000,

    collected_cents:
      100000,

    refunded_cents:
      0,

    stripe_checkout_session_id:
      "cs_founder",

    paid_at:
      "2026-11-01T12:30:00Z",
  };

  f.s.reservation = {
    id: uid(4),

    signup_id:
      owner,

    state_code:
      "FL",

    seat_number:
      12,

    status:
      "paid",

    stripe_checkout_session_id:
      "cs_founder",

    created_at:
      "2026-11-01T12:00:00Z",

    paid_at:
      "2026-11-01T12:30:00Z",
  };
}

// ============================================================================
// TEST 1 — REGULAR MEMBER AND COMPLETE BENEFITS RESPONSE
// ============================================================================

test(
  "regular account retains complete benefits response and real merchant metadata",
  async () => {
    const f = fixture();

    const response = await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    const data = response.body.data;

    const requiredFields = [
      "summary",
      "member",
      "profile",
      "memberCard",
      "card",
      "access",
      "accessPerks",
      "accessCatalog",
      "offers",
      "accessOffers",
      "partnerBenefits",
      "redemption",
      "claim",
      "benefits",
      "cardLeoBenefits",
      "featuredBenefits",
      "groups",
      "categories",
      "featureFlags",
      "onboarding",
      "rewardAccount",
      "filters",
      "links",
    ];

    for (const key of requiredFields) {
      assert.ok(
        key in data,
        key
      );
    }

    assert.equal(
      data.member.id,
      owner
    );

    assert.equal(
      data.entitlements.membershipType,
      "regular"
    );

    assert.equal(
      data.member.monthlyFeeAmount,
      20
    );

    assert.equal(
      data.card.lastFour,
      "1234"
    );

    assert.equal(
      f.s.catalogCalls[0].memberKey,
      "CLRpermanent"
    );

    const offer = data.offers[0];

    assert.equal(
      offer.merchantName,
      "Example Pizza"
    );

    assert.equal(
      offer.merchant.name,
      "Example Pizza"
    );

    assert.equal(
      offer.logo,
      "https://example.invalid/logo.png"
    );

    assert.equal(
      offer.description,
      "Save on eligible pizza orders."
    );

    assert.match(
      offer.terms,
      /Excludes delivery fees/
    );

    assert.match(
      offer.redemptionInstructions,
      /Choose an eligible location/
    );

    assert.equal(
      offer.locations[0].fullAddress,
      "123 Main Street, Suite 2, Miami, FL, 33101, US"
    );

    assert.deepEqual(
      data.accessOffers,
      data.offers
    );

    assert.deepEqual(
      data.partnerBenefits,
      data.offers
    );

    assert.equal(
      offer.claimable,
      false
    );
  }
);

// ============================================================================
// TEST 2 — LIFETIME FOUNDER BENEFITS
// ============================================================================

test(
  "verified founder receives existing benefits without recurring fees or higher tier grant",
  async () => {
    const f = fixture();

    founder(f);

    const response = await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    const data = response.body.data;

    assert.equal(
      data.entitlements.isLifetimeFounder,
      true
    );

    assert.equal(
      data.member.monthlyFeeAmount,
      0
    );

    assert.equal(
      data.member.activationFeeAmount,
      0
    );

    assert.equal(
      data.member.billingDay,
      null
    );

    assert.equal(
      data.member.payment_status,
      "paid"
    );

    assert.equal(
      data.member.state,
      "FL"
    );

    assert.equal(
      data.summary.founderSeatNumber,
      12
    );

    assert.equal(
      data.member.tier,
      "core"
    );

    assert.equal(
      data.offers.length,
      1
    );

    assert.equal(
      data.access.ready,
      true
    );
  }
);

// ============================================================================
// TEST 3 — REFUNDED FOUNDER
// ============================================================================

test(
  "refunded founder is denied without requesting regular enrollment payment",
  async () => {
    const f = fixture();

    founder(f);

    f.s.payment.status = "refunded";

    f.s.payment.refunded_cents = 100000;

    const response = await call(f);

    assert.equal(
      response.statusCode,
      403
    );

    assert.equal(
      response.body.details.requiresPayment,
      false
    );

    assert.equal(
      response.body.details.redirectTo,
      "/founders.html"
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 4 — BLOCKED FOUNDER ACCOUNT
// ============================================================================

test(
  "globally blocked founder cannot load catalog or optional financial records",
  async () => {
    const f = fixture();

    founder(f);

    f.s.member.status = "blocked";

    const response = await call(f);

    assert.equal(
      response.statusCode,
      403
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );

    assert.equal(
      f.s.calls.some(
        (call) =>
          call.table === "member_cards"
      ),
      false
    );
  }
);

// ============================================================================
// TEST 5 — UNPAID REGULAR MEMBER
// ============================================================================

test(
  "regular unpaid account retains payment-required denial",
  async () => {
    const f = fixture();

    Object.assign(
      f.s.member,
      {
        payment_status:
          "unpaid",

        membership_status:
          "payment_pending",

        status:
          "pending",
      }
    );

    const response = await call(f);

    assert.equal(
      response.statusCode,
      403
    );

    assert.equal(
      response.body.details.requiresPayment,
      true
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );

    assert.equal(
      response.headers["Set-Cookie"],
      undefined
    );
  }
);

// ============================================================================
// TEST 6 — MEMBER IDENTITY IS SERVER VERIFIED
// ============================================================================

test(
  "query and cookie fields cannot select another member or grant founder access",
  async () => {
    const f = fixture();

    const response = await call(f, {
      query: {
        member_id:
          uid(99),

        email:
          "other@test.invalid",

        isLifetimeFounder:
          true,
      },
    });

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.data.member.id,
      owner
    );

    assert.equal(
      response.body.data.member.isLifetimeFounder,
      false
    );

    assert.equal(
      f.s.calls.some(
        (call) =>
          call.filters.some(
            ([key]) => key === "email"
          )
      ),
      false
    );
  }
);

// ============================================================================
// TEST 7 — SESSION AUTHENTICATION REQUIRED
// ============================================================================

test(
  "a session without its verification token is denied before account and catalog lookup",
  async () => {
    const f = fixture();

    const response = await call(f, {
      headers: {
        cookie: "",
      },
    });

    assert.equal(
      response.statusCode,
      401
    );

    assert.equal(
      f.s.calls.length,
      0
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 8 — INVALID BEARER SESSION
// ============================================================================

test(
  "invalid bearer cannot fall back to valid cookie",
  async () => {
    const f = fixture();

    f.s.authError = true;

    const req = request();

    req.headers.authorization =
      "Bearer invalid";

    const response = await call(f, req);

    assert.equal(
      response.statusCode,
      401
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 9 — VERIFIED BEARER SESSION
// ============================================================================

test(
  "verified bearer uses existing member portal mapping",
  async () => {
    const f = fixture();

    const response = await call(f, {
      headers: {
        authorization:
          "Bearer verified",
      },
    });

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.data.member.id,
      owner
    );
  }
);

// ============================================================================
// TEST 10 — AUTHENTICATION DATABASE OUTAGE
// ============================================================================

test(
  "auth storage outage returns retriable error without clearing login or assigning fees",
  async () => {
    const f = fixture();

    f.s.errorTable = "signups";

    const response = await call(f);

    assert.equal(
      response.statusCode,
      503
    );

    assert.equal(
      response.headers["Set-Cookie"],
      undefined
    );

    assert.equal(
      response.body.redirectTo,
      undefined
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 11 — ACCESS CATALOG OUTAGE
// ============================================================================

test(
  "catalog failure retains internal benefits and safe provider diagnostics",
  async () => {
    const f = fixture();

    f.s.catalogError = true;

    const response = await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.data.accessCatalog.loaded,
      false
    );

    assert.equal(
      response.body.data.accessCatalog.providerError.status,
      503
    );

    assert.ok(
      response.body.data.benefits.length > 0
    );

    assert.equal(
      JSON.stringify(response.body).includes(
        "PRIVATE_PROVIDER_PAYLOAD"
      ),
      false
    );
  }
);

// ============================================================================
// TEST 12 — SAVED ACCESS MEMBER IDENTIFIER
// ============================================================================

test(
  "catalog requires saved identifier but not successful prior AMT sync",
  async () => {
    const f = fixture();

    f.s.member.access_perks_ready = false;

    f.s.member.access_member_status =
      "sync_failed";

    const response = await call(f);

    assert.equal(
      response.body.data.offers.length,
      1
    );

    const other = fixture();

    other.s.member.access_member_identifier =
      "";

    const otherResponse =
      await call(other);

    assert.equal(
      otherResponse.statusCode,
      200
    );

    assert.equal(
      otherResponse.body.data.accessCatalog.reason,
      "access_member_identifier_missing"
    );

    assert.equal(
      other.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 13 — SUSPENDED ACCESS MEMBERSHIP
// ============================================================================

test(
  "suspended Access record does not report catalog or redemption ready",
  async () => {
    const f = fixture();

    f.s.member.access_member_status =
      "SUSPEND";

    const response = await call(f);

    assert.equal(
      response.body.data.access.ready,
      false
    );

    assert.equal(
      response.body.data.redemption.ready,
      false
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 14 — PRIVATE CREDENTIAL PROTECTION
// ============================================================================

test(
  "catalog does not expose passwords, sessions, codes or provider payloads",
  async () => {
    const response =
      await call(fixture());

    const body =
      JSON.stringify(response.body);

    const sensitiveValues = [
      token,

      "PRIVATE_HASH",

      "PRIVATE_NOTES",

      "PRIVATE_ACCESS",

      "PRIVATE_CARD",

      "PRIVATE_PAN",

      "PRIVATE_REDEMPTION_CODE",

      "PRIVATE_URL",
    ];

    for (const value of sensitiveValues) {
      assert.equal(
        body.includes(value),
        false,
        value
      );
    }
  }
);

// ============================================================================
// TEST 15 — SEARCH AND PAGINATION
// ============================================================================

test(
  "existing search and pagination are preserved",
  async () => {
    const f = fixture();

    const response = await call(f, {
      query: {
        search:
          "unmatched merchant",

        per_page:
          "50",

        max_pages:
          "3",
      },
    });

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.data.offers.length,
      0
    );

    assert.equal(
      f.s.catalogCalls[0].pageSize,
      50
    );

    assert.equal(
      f.s.catalogCalls[0].maxPages,
      3
    );

    assert.equal(
      response.body.data.filters.search,
      "unmatched merchant"
    );
  }
);

// ============================================================================
// TEST 16 — MEMBERSHIP STATE CHANGES
// ============================================================================

test(
  "changed member snapshot cannot use earlier founder decision",
  async () => {
    const f = fixture();

    f.handler = createBenefitsHandler({
      ...f.options,

      authenticate: async (req) => {
        const context =
          await f.options.authenticate(req);

        f.s.member.status =
          "blocked";

        return context;
      },
    });

    const response =
      await call(f);

    assert.equal(
      response.statusCode,
      503
    );

    assert.equal(
      response.body.code,
      "MEMBER_SNAPSHOT_CHANGED"
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 17 — SUPPORTED HTTP METHOD
// ============================================================================

test(
  "only GET is allowed before any lookup",
  async () => {
    const f = fixture();

    const response = await call(f, {
      method: "POST",
    });

    assert.equal(
      response.statusCode,
      405
    );

    assert.equal(
      f.s.calls.length,
      0
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);

// ============================================================================
// TEST 18 — ACCESS PRODUCTION REVIEW REQUIREMENTS
//
// Verifies:
// - Business name.
// - Complete participating address.
// - In-store Show instructions.
// - In-store Print instructions.
// - Call instructions.
// - Online Link instructions.
// ============================================================================

test(
  "provider business name, full address and all four redemption instructions reach every offer alias",
  async () => {
    const f = fixture();

    f.s.offers = [
      realOffers.normalizeAccessOffer({
        offer_key:
          "provider-offer",

        title:
          "20% off",

        business: {
          business_name:
            "Example Restaurant",

          locations: [
            {
              address: {
                address_line_1:
                  "123 Main Street",

                city_locality:
                  "Miami",

                state_region:
                  "FL",

                postal_code:
                  "33101",
              },

              full_address:
                "123 Main Street, Miami, FL 33101",
            },
          ],
        },

        display_instructions: {
          instore_show:
            "Show the offer.",

          instore_print:
            "Print the offer.",

          call:
            "Call the location.",

          online_link:
            "Open the offer link.",
        },

        redemption: {
          code:
            "PRIVATE_CODE",
        },
      }),
    ];

    const response = await call(f, {
      query: {
        search:
          "Example Restaurant",
      },
    });

    assert.equal(
      response.statusCode,
      200
    );

    const data =
      response.body.data;

    const offerCollections = [
      data.offers,

      data.accessOffers,

      data.partnerBenefits,

      data.accessCatalog.offers,
    ];

    for (const offers of offerCollections) {
      assert.equal(
        offers.length,
        1
      );

      const offer =
        offers[0];

      // Business name.

      assert.equal(
        offer.businessName,
        "Example Restaurant"
      );

      assert.equal(
        offer.merchantName,
        "Example Restaurant"
      );

      // Complete street address and ZIP code.

      assert.equal(
        offer.locations[0].fullAddress,
        "123 Main Street, Miami, FL 33101"
      );

      assert.equal(
        offer.locations[0].postalCode,
        "33101"
      );

      // All four redemption methods.

      assert.equal(
        offer.redemptionTypes.length,
        4
      );

      assert.equal(
        offer.redemption.instructionsByType.length,
        4
      );

      assert.match(
        offer.redemptionInstructions,
        /Print the offer/
      );

      // Credential presence is reported safely.

      assert.equal(
        offer.redemption.hasCode,
        true
      );

      assert.equal(
        offer.claimable,
        false
      );
    }

    assert.ok(
      !JSON.stringify(response.body).includes(
        "PRIVATE_CODE"
      )
    );
  }
);

// ============================================================================
// TEST 19 — MULTIPLE PARTICIPATING LOCATIONS
// ============================================================================

test(
  "multiple participating locations keep their individual addresses and postal codes",
  async () => {
    const f = fixture();

    f.s.offers = [
      realOffers.normalizeAccessOffer({
        offer_key:
          "local-offer",

        title:
          "Member savings",

        business: {
          business_name:
            "Example Market",

          locations: [
            {
              id:
                "miami",

              address: {
                address_line_1:
                  "11 First Street",

                city:
                  "Miami",

                state:
                  "FL",

                postal_code:
                  "33101",
              },
            },

            {
              id:
                "tampa",

              address: {
                address_line_1:
                  "22 Second Street",

                city:
                  "Tampa",

                state:
                  "FL",

                postal_code:
                  "33602",
              },
            },
          ],
        },
      }),
    ];

    const response = await call(f, {
      query: {
        postal_code:
          "33101",
      },
    });

    assert.equal(
      response.statusCode,
      200
    );

    const offer =
      response.body.data.offers[0];

    assert.equal(
      f.s.catalogCalls[0].postalCode,
      "33101"
    );

    assert.equal(
      offer.locations.length,
      2
    );

    assert.deepEqual(
      offer.locations.map(
        (location) => location.postalCode
      ),

      [
        "33101",
        "33602",
      ]
    );

    assert.match(
      offer.locations[0].fullAddress,
      /11 First Street.*Miami.*33101/
    );

    assert.match(
      offer.locations[1].fullAddress,
      /22 Second Street.*Tampa.*33602/
    );
  }
);

// ============================================================================
// TEST 20 — MISSING PROVIDER DISPLAY DATA
// ============================================================================

test(
  "missing display metadata remains unavailable without fabricated merchant or instructions",
  async () => {
    const f = fixture();

    f.s.offers = [
      realOffers.normalizeAccessOffer({
        offer_key:
          "missing",

        title:
          "Member offer",
      }),
    ];

    const response =
      await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    const offer =
      response.body.data.offers[0];

    assert.equal(
      offer.businessName,
      ""
    );

    assert.equal(
      offer.redemptionInstructions,
      ""
    );

    assert.deepEqual(
      offer.redemption.instructionsByType,
      []
    );

    assert.deepEqual(
      offer.locations,
      []
    );

    assert.equal(
      offer.claimable,
      false
    );
  }
);

// ============================================================================
// TEST 21 — CATALOG PAGINATION SAFETY
// ============================================================================

test(
  "truncated catalog retains accurate offer counts and page-limit indication",
  async () => {
    const f = fixture();

    f.s.hitSafetyLimit = true;

    const response =
      await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    const catalog =
      response.body.data.accessCatalog;

    assert.equal(
      catalog.hitSafetyLimit,
      true
    );

    assert.equal(
      catalog.count,
      catalog.offers.length
    );

    assert.match(
      catalog.message,
      /page limit/i
    );
  }
);

// ============================================================================
// TEST 22 — ACCESS CONFIGURATION UNAVAILABLE
// ============================================================================

test(
  "unconfigured Access catalog keeps internal Card Leo benefits available",
  async () => {
    const f = fixture();

    f.handler = createBenefitsHandler({
      ...f.options,

      accessOffers: {
        ...f.options.accessOffers,

        validateAccessOffersConfiguration: () => ({
          valid: false,
        }),
      },
    });

    const response =
      await call(f);

    assert.equal(
      response.statusCode,
      200
    );

    assert.equal(
      response.body.data.accessCatalog.loaded,
      false
    );

    assert.equal(
      response.body.data.accessCatalog.reason,
      "access_offers_not_configured"
    );

    assert.ok(
      response.body.data.cardLeoBenefits.length > 0
    );

    assert.equal(
      f.s.catalogCalls.length,
      0
    );
  }
);