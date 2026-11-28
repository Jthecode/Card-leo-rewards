/**
 * File 46 — Founder administration and review.
 *
 * GET /api/admin/founders
 *
 * Authorization:
 * Bearer <verified Supabase administrator access token>
 *
 * Optional query parameters:
 * view=memberships|reservations
 * state=FL
 * status=active
 * memberId=<signups UUID>
 * after=<cursor UUID>
 * limit=25
 *
 * Maximum page size: 50.
 * Status values depend on the selected view.
 *
 * Read-only:
 * No activation overrides, state changes, seat releases or payouts.
 * Payments and seat assignment remain in the verified checkout/webhook flow.
 */

import {
  authenticateAdmin,
  AdminAuthError,
  ADMIN_PERMISSION_GROUPS,
} from "../../lib/admin-auth.js";

import {
  PROGRAM_RULES,
  US_STATE_CODES,
} from "../../lib/program-rules.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

import {
  logRequestSuccess,
} from "../../lib/logger.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OCCUPIED = [
  "held",
  "checkout_created",
  "payment_pending",
  "paid",
];

const RESERVATION_STATUSES = [
  ...OCCUPIED,
  "expired",
  "failed",
];

const MEMBERSHIP_STATUSES = [
  "active",
  "suspended",
  "revoked",
];

const REQUIRED =
  ADMIN_PERMISSION_GROUPS.FOUNDERS;

const CAP =
  PROGRAM_RULES.founder.maximumPerState;

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

const iso = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

class FounderAdminError extends Error {
  constructor(status, code, message) {
    super(message);

    this.status = status;
    this.code = code;
  }
}

function unavailable() {
  return new FounderAdminError(
    503,
    "FOUNDER_ADMIN_UNAVAILABLE",
    "Founder records could not be verified. Please try again later."
  );
}

function invalid() {
  return new FounderAdminError(
    400,
    "INVALID_FOUNDER_FILTER",
    "Use valid founder view, state, status, memberId, after and limit filters."
  );
}

function readFilters(query = {}) {
  const allowed = [
    "view",
    "state",
    "status",
    "memberId",
    "after",
    "limit",
  ];

  if (
    Object.keys(query).some(
      (key) => !allowed.includes(key)
    ) ||
    Object.values(query).some(
      (value) =>
        typeof value !== "string" ||
        !value.trim()
    )
  ) {
    throw invalid();
  }

  const view =
    query.view || "memberships";

  if (
    ![
      "memberships",
      "reservations",
    ].includes(view)
  ) {
    throw invalid();
  }

  const state = query.state
    ? query.state.toUpperCase()
    : null;

  if (
    state &&
    !US_STATE_CODES.includes(state)
  ) {
    throw invalid();
  }

  const statuses =
    view === "memberships"
      ? MEMBERSHIP_STATUSES
      : RESERVATION_STATUSES;

  if (
    query.status &&
    !statuses.includes(query.status)
  ) {
    throw invalid();
  }

  if (
    query.memberId &&
    !UUID.test(query.memberId)
  ) {
    throw invalid();
  }

  if (
    query.after &&
    !UUID.test(query.after)
  ) {
    throw invalid();
  }

  const limit =
    query.limit === undefined
      ? 25
      : Number(query.limit);

  if (
    (
      query.limit !== undefined &&
      !/^\d+$/.test(query.limit)
    ) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    throw invalid();
  }

  return {
    view,
    state,
    status: query.status || null,

    memberId:
      query.memberId?.toLowerCase() ||
      null,

    after:
      query.after?.toLowerCase() ||
      null,

    limit,
  };
}

function validateSeat(row) {
  if (
    !UUID.test(text(row.signup_id)) ||
    !US_STATE_CODES.includes(
      row.state_code
    ) ||
    !Number.isInteger(
      row.seat_number
    ) ||
    row.seat_number < 1 ||
    row.seat_number > CAP
  ) {
    throw unavailable();
  }
}

function publicRow(row, view) {
  validateSeat(row);

  if (view === "reservations") {
    if (
      !UUID.test(text(row.id)) ||
      !RESERVATION_STATUSES.includes(
        row.status
      ) ||
      !iso(row.created_at) ||
      !iso(row.expires_at) ||
      (
        row.status === "paid" &&
        !iso(row.paid_at)
      )
    ) {
      throw unavailable();
    }

    return {
      id: row.id,
      memberId: row.signup_id,
      stateCode: row.state_code,
      seatNumber: row.seat_number,

      reservationStatus:
        row.status,

      createdAt:
        iso(row.created_at),

      expiresAt:
        iso(row.expires_at),

      paidAt:
        iso(row.paid_at),

      occupiesSeat:
        OCCUPIED.includes(
          row.status
        ),

      // Elapsed time is not proof that an unpaid
      // checkout can safely be released.
      automaticallyReleasable: false,
    };
  }

  if (
    !MEMBERSHIP_STATUSES.includes(
      row.status
    ) ||
    !UUID.test(
      text(row.reservation_id)
    ) ||
    !UUID.test(
      text(row.payment_id)
    ) ||
    row.purchase_cents !==
      PROGRAM_RULES.founder.purchaseCents ||
    !iso(row.activated_at) ||
    !iso(row.created_at)
  ) {
    throw unavailable();
  }

  return {
    id: row.signup_id,
    memberId: row.signup_id,
    stateCode: row.state_code,
    seatNumber: row.seat_number,

    membershipStatus:
      row.status,

    reservationId:
      row.reservation_id,

    paymentId:
      row.payment_id,

    purchasePriceCents:
      row.purchase_cents,

    currency: "USD",

    activatedAt:
      iso(row.activated_at),

    createdAt:
      iso(row.created_at),
  };
}

function safeContext(
  context,
  row,
  view
) {
  const member =
    context?.member;

  const entitlement =
    context?.entitlements;

  if (
    member?.id !== row.memberId ||
    typeof entitlement?.canUseBenefits !==
      "boolean" ||
    typeof entitlement?.canRecruit !==
      "boolean" ||
    typeof entitlement?.isLifetimeFounder !==
      "boolean"
  ) {
    throw unavailable();
  }

  const matchesSeat =
    entitlement.founderState ===
      row.stateCode &&
    entitlement.founderSeatNumber ===
      row.seatNumber;

  if (
    entitlement.isLifetimeFounder &&
    (
      !matchesSeat ||
      entitlement.membershipType !==
        "founder" ||
      entitlement.requiresMonthlyPayment !==
        false ||
      entitlement.monthlyChargeCents !==
        0
    )
  ) {
    throw unavailable();
  }

  const verified =
    entitlement.isLifetimeFounder &&
    matchesSeat;

  // A stale list row must not report an active
  // founder after a fresh suspension.
  const statusMatches =
    view === "memberships"
      ? row.membershipStatus === "active"
      : row.reservationStatus === "paid";

  return {
    member: {
      id: member.id,

      firstName:
        text(member.first_name),

      lastName:
        text(member.last_name),

      email:
        text(member.email),
    },

    verification:
      verified && statusMatches
        ? "verified_lifetime_founder"
        : "review_required",

    requiresReview:
      !(verified && statusMatches),

    access: {
      lifetimeFounderVerified:
        verified && statusMatches,

      benefitsActive:
        verified &&
        statusMatches &&
        entitlement.canUseBenefits,

      recruitingAllowed:
        verified &&
        statusMatches &&
        entitlement.canRecruit,

      monthlyChargeCents:
        verified && statusMatches
          ? 0
          : null,

      payoutEligibilityVerified:
        false,
    },
  };
}

export function createAdminFoundersHandler({
  authenticate =
    authenticateAdmin,

  rateLimit =
    adminRateLimit,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getEntitlements = async (id) =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(id),

  audit = (req, metadata) =>
    logRequestSuccess(
      req,
      metadata
    ),

  now = () => Date.now(),

  timeoutMs = 5000,

  runBudgetMs = 25000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000 ||
    !Number.isInteger(runBudgetMs) ||
    runBudgetMs < timeoutMs ||
    runBudgetMs > 50000
  ) {
    throw new TypeError(
      "Invalid founder administration timeouts."
    );
  }

  return async function handler(
    req,
    res
  ) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vary",
      "Authorization"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    const reply = (
      status,
      payload
    ) =>
      res
        .status(status)
        .json(payload);

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",
        "GET"
      );

      return reply(405, {
        ok: false,
        success: false,
        code: "METHOD_NOT_ALLOWED",
      });
    }

    const started =
      Date.now();

    async function bounded(
      operation
    ) {
      const remaining =
        Math.min(
          timeoutMs,
          runBudgetMs -
            (
              Date.now() -
              started
            )
        );

      if (remaining <= 0) {
        throw unavailable();
      }

      let timer;

      try {
        return await Promise.race([
          Promise.resolve(
            operation
          ),

          new Promise(
            (_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    unavailable()
                  ),
                remaining
              );
            }
          ),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function read(
      query
    ) {
      const result =
        await bounded(
          query.abortSignal(
            AbortSignal.timeout(
              timeoutMs
            )
          )
        );

      if (result.error) {
        throw unavailable();
      }

      return result.data;
    }

    try {
      if (
        rateLimit(
          req,
          res
        )?.allowed === false
      ) {
        throw new FounderAdminError(
          429,
          "ADMIN_RATE_LIMITED",
          "Too many requests. Please try again shortly."
        );
      }

      const admin =
        await bounded(
          authenticate(
            req,
            {
              requiredPermissions:
                REQUIRED,
            }
          )
        );

      if (
        !UUID.test(
          text(admin?.id)
        ) ||
        !REQUIRED.every(
          (key) =>
            admin.permissions?.[key] ===
            true
        )
      ) {
        throw new FounderAdminError(
          403,
          "ADMIN_PERMISSION_REQUIRED",
          "Founder administration permissions are required."
        );
      }

      const filters =
        readFilters(
          req.query
        );

      if (
        req.body != null &&
        (
          typeof req.body !==
            "object" ||
          Array.isArray(
            req.body
          ) ||
          Object.keys(
            req.body
          ).length
        )
      ) {
        throw invalid();
      }

      const client =
        await bounded(
          getClient()
        );

      const byState =
        new Map(
          US_STATE_CODES.map(
            (state) => [
              state,
              {
                stateCode:
                  state,

                maximumFounders:
                  CAP,

                paidSeats:
                  0,

                reservedSeats:
                  0,

                availableSpots:
                  CAP,
              },
            ]
          )
        );

      const seats =
        new Set();

      const owners =
        new Set();

      let cursor =
        null;

      let complete =
        false;

      // Keyset pagination avoids Supabase's usual
      // 1,000-row response limit.
      for (
        let page = 0;
        page < 6;
        page += 1
      ) {
        let query =
          client
            .from(
              "clr_founder_reservations"
            )
            .select(
              "id,signup_id,state_code,seat_number,status"
            )
            .in(
              "status",
              OCCUPIED
            )
            .order(
              "id",
              {
                ascending: true,
              }
            )
            .limit(1000);

        if (cursor) {
          query =
            query.gt(
              "id",
              cursor
            );
        }

        const rows =
          await read(
            query
          );

        if (
          !Array.isArray(
            rows
          ) ||
          rows.length >
            1000
        ) {
          throw unavailable();
        }

        for (
          const row of rows
        ) {
          validateSeat(
            row
          );

          const seat =
            `${row.state_code}:${row.seat_number}`;

          if (
            !UUID.test(
              text(row.id)
            ) ||
            !OCCUPIED.includes(
              row.status
            ) ||
            seats.has(
              seat
            ) ||
            owners.has(
              row.signup_id
            )
          ) {
            throw unavailable();
          }

          seats.add(
            seat
          );

          owners.add(
            row.signup_id
          );

          const state =
            byState.get(
              row.state_code
            );

          if (
            row.status ===
            "paid"
          ) {
            state.paidSeats +=
              1;
          } else {
            state.reservedSeats +=
              1;
          }

          state.availableSpots -=
            1;

          if (
            state.availableSpots <
            0
          ) {
            throw unavailable();
          }
        }

        if (
          rows.length <
          1000
        ) {
          complete =
            true;

          break;
        }

        cursor =
          rows
            .at(-1)
            .id;
      }

      if (!complete) {
        throw unavailable();
      }

      const membershipView =
        filters.view ===
        "memberships";

      const key =
        membershipView
          ? "signup_id"
          : "id";

      let query =
        client
          .from(
            membershipView
              ? "clr_founder_memberships"
              : "clr_founder_reservations"
          )
          .select(
            membershipView
              ? "signup_id,reservation_id,state_code,seat_number,payment_id,status,purchase_cents,activated_at,created_at"
              : "id,signup_id,state_code,seat_number,status,created_at,expires_at,paid_at"
          )
          .order(
            key,
            {
              ascending: true,
            }
          )
          .limit(
            filters.limit + 1
          );

      if (filters.state) {
        query =
          query.eq(
            "state_code",
            filters.state
          );
      }

      if (filters.status) {
        query =
          query.eq(
            "status",
            filters.status
          );
      }

      if (
        filters.memberId
      ) {
        query =
          query.eq(
            "signup_id",
            filters.memberId
          );
      }

      if (
        filters.after
      ) {
        query =
          query.gt(
            key,
            filters.after
          );
      }

      const raw =
        await read(
          query
        );

      if (
        !Array.isArray(
          raw
        ) ||
        raw.length >
          filters.limit + 1
      ) {
        throw unavailable();
      }

      const pageIds =
        new Set();

      const allRows =
        raw.map(
          (row) => {
            const safe =
              publicRow(
                row,
                filters.view
              );

            if (
              pageIds.has(
                safe.id
              ) ||
              (
                filters.state &&
                safe.stateCode !==
                  filters.state
              ) ||
              (
                filters.memberId &&
                safe.memberId !==
                  filters.memberId
              ) ||
              (
                filters.status &&
                row.status !==
                  filters.status
              )
            ) {
              throw unavailable();
            }

            pageIds.add(
              safe.id
            );

            return safe;
          }
        );

      const rows =
        allRows.slice(
          0,
          filters.limit
        );

      for (
        let offset = 0;
        offset < rows.length;
        offset += 5
      ) {
        await Promise.all(
          rows
            .slice(
              offset,
              offset + 5
            )
            .map(
              async (row) => {
                try {
                  Object.assign(
                    row,

                    safeContext(
                      await bounded(
                        getEntitlements(
                          row.memberId
                        )
                      ),

                      row,

                      filters.view
                    )
                  );
                } catch {
                  row.member = {
                    id:
                      row.memberId,

                    firstName:
                      null,

                    lastName:
                      null,

                    email:
                      null,
                  };

                  row.verification =
                    "unavailable";

                  row.requiresReview =
                    true;

                  row.access =
                    null;
                }
              }
            )
        );
      }

      const timestamp =
        now();

      if (
        !Number.isFinite(
          timestamp
        ) ||
        Date.now() - started >=
          runBudgetMs
      ) {
        throw unavailable();
      }

      const states = [
        ...byState.values(),
      ];

      const hasMore =
        raw.length >
        filters.limit;

      const response = {
        ok: true,

        success: true,

        ledgerSource:
          "clr",

        readOnly:
          true,

        checkedAt:
          new Date(
            timestamp
          ).toISOString(),

        filters,

        rows,

        pagination: {
          limit:
            filters.limit,

          hasMore,

          nextCursor:
            hasMore
              ? rows.at(-1).id
              : null,
        },

        capacity: {
          scope:
            "all_50_states",

          states,

          maximumSeats:
            US_STATE_CODES.length *
            CAP,

          paidSeats:
            states.reduce(
              (sum, state) =>
                sum +
                state.paidSeats,
              0
            ),

          reservedSeats:
            states.reduce(
              (sum, state) =>
                sum +
                state.reservedSeats,
              0
            ),

          availableSpots:
            states.reduce(
              (sum, state) =>
                sum +
                state.availableSpots,
              0
            ),

          basis:
            "occupied_reservations_not_active_entitlements",

          elapsedReservationsRemainOccupied:
            true,

          independentReads:
            true,
        },

        rules: {
          purchasePriceCents:
            PROGRAM_RULES
              .founder
              .purchaseCents,

          currency:
            "USD",

          maximumPerState:
            CAP,

          lifetimeMembership:
            true,

          statePermanent:
            true,

          founderEnrollmentChargeCents:
            0,

          founderMonthlyChargeCents:
            0,

          recruitingAllowed:
            true,

          voluntaryRefundsAllowed:
            false,

          sharedPoolCount:
            1,

          poolPayoutIntervalMonths:
            PROGRAM_RULES
              .pool
              .payoutIntervalMonths,

          minimumPayoutHoldDays:
            PROGRAM_RULES
              .payout
              .minimumHoldDays,

          minimumQualifyingPersonalRecruits:
            PROGRAM_RULES
              .payout
              .minimumQualifyingPersonalRecruits,

          projectedPoolIncomeCents:
            null,

          payoutEligibilityVerified:
            false,
        },

        requiresReview:
          rows.some(
            (row) =>
              row.requiresReview
          ),
      };

      try {
        await bounded(
          audit(
            req,
            {
              action:
                "admin_founders_read",

              adminId:
                admin.id,

              view:
                filters.view,

              returnedCount:
                rows.length,
            }
          )
        );
      } catch {
        // Logging failure does not alter founder
        // records or grant access.
      }

      return reply(
        200,
        response
      );
    } catch (error) {
      const safe =
        error instanceof
          AdminAuthError ||
        error instanceof
          FounderAdminError
          ? error
          : unavailable();

      if (
        safe.status === 401
      ) {
        res.setHeader(
          "WWW-Authenticate",
          "Bearer"
        );
      }

      return reply(
        safe.status,
        {
          ok: false,

          success: false,

          code:
            safe.code,

          message:
            safe.message,
        }
      );
    }
  };
}

export default createAdminFoundersHandler();