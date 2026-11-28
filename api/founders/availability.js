/**
 * Card Leo Rewards — File 16.
 *
 * GET /api/founders/availability?state=FL
 *
 * Public, read-only availability snapshot for one of the 50 US states.
 *
 * Does not:
 * - Reserve a seat
 * - Create checkout
 * - Release holds
 * - Grant membership
 *
 * File 6 counts paid seats and occupied reservations.
 *
 * Expired-looking holds remain occupied until the verified
 * reservation-release workflow frees them.
 */

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  normalizeUSState,
} from "../../lib/validation.js";

import {
  applyRateLimit,
} from "../../lib/rate-limit.js";

const STATE_KEYS = [
  "state",
  "stateCode",
  "state_code",
];

const INVALID_STATE_MESSAGE =
  "Provide one valid US state, for example ?state=FL.";

/* ==========================================================================
   QUERY VALIDATION
============================================================================ */

function requestedState(req) {
  const queryValues = [];

  for (const key of STATE_KEYS) {
    const value = req.query?.[key];

    if (value === undefined) {
      continue;
    }

    if (typeof value !== "string") {
      return "";
    }

    queryValues.push(value);
  }

  const urlValues = [];

  if (typeof req.url === "string") {
    try {
      const url = new URL(
        req.url,
        "https://www.cardleorewards.com"
      );

      for (const key of STATE_KEYS) {
        urlValues.push(
          ...url.searchParams.getAll(key)
        );
      }
    } catch {
      return "";
    }
  }

  if (
    queryValues.length > 1 ||
    urlValues.length > 1
  ) {
    return "";
  }

  const fromQuery = queryValues.length
    ? normalizeUSState(queryValues[0])
    : null;

  const fromUrl = urlValues.length
    ? normalizeUSState(urlValues[0])
    : null;

  if (
    fromQuery !== null &&
    fromUrl !== null &&
    fromQuery !== fromUrl
  ) {
    return "";
  }

  return fromQuery ?? fromUrl ?? "";
}

/* ==========================================================================
   PUBLIC RESPONSE
============================================================================ */

function publicSnapshot(row, stateCode) {
  const maximum =
    PROGRAM_RULES.founder.maximumPerState;

  if (
    !row ||
    row.stateCode !== stateCode ||
    row.maximumFounders !== maximum ||
    !Number.isSafeInteger(row.paidFounders) ||
    row.paidFounders < 0 ||
    !Number.isSafeInteger(row.reservedSpots) ||
    row.reservedSpots < 0 ||
    !Number.isSafeInteger(row.availableSpots) ||
    row.availableSpots < 0 ||
    (
      row.paidFounders +
      row.reservedSpots +
      row.availableSpots
    ) !== maximum ||
    row.founderPriceCents !==
      PROGRAM_RULES.founder.purchaseCents ||
    !Number.isFinite(
      Date.parse(row.checkedAt)
    )
  ) {
    throw new Error(
      "Invalid availability snapshot."
    );
  }

  // Explicitly select public fields.
  // Never spread a raw database/provider row.
  return {
    stateCode,

    maximumFounders:
      maximum,

    paidFounders:
      row.paidFounders,

    reservedSpots:
      row.reservedSpots,

    availableSpots:
      row.availableSpots,

    canReserve:
      row.availableSpots > 0,

    soldOut:
      row.paidFounders === maximum,

    temporarilyFullyReserved:
      row.availableSpots === 0 &&
      row.paidFounders < maximum,

    founderPriceCents:
      PROGRAM_RULES.founder.purchaseCents,

    currency:
      PROGRAM_RULES.currency,

    monthlyChargeCents:
      PROGRAM_RULES.founder.monthlyCents,

    lifetimeMembership:
      PROGRAM_RULES.founder.lifetimeMembership,

    recruitingAllowed:
      PROGRAM_RULES.founder.recruitingAllowed,

    poolPayoutIntervalMonths:
      PROGRAM_RULES.pool.payoutIntervalMonths,

    checkedAt:
      new Date(row.checkedAt).toISOString(),

    availabilityOnly:
      true,

    reservationCreated:
      false,
  };
}

/* ==========================================================================
   HANDLER FACTORY
============================================================================ */

export function createFounderAvailabilityHandler({
  getAvailability = async stateCode =>
    (
      await import(
        "../../lib/founders.js"
      )
    ).getFounderAvailability(stateCode),

  rateLimit = (req, res) =>
    applyRateLimit(
      req,
      res,
      {
        prefix:
          "founder-availability",

        limit:
          60,

        windowMs:
          60 * 1000,

        includeMethod:
          true,
      }
    ),

  timeoutMs = 10000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid founder availability timeout."
    );
  }

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "Availability timeout."
                )
              ),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function fail(
    res,
    status,
    code,
    message,
    extra = {}
  ) {
    return res.status(status).json({
      success: false,
      ok: false,

      code,

      error:
        code.toLowerCase(),

      message,

      ...extra,
    });
  }

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, max-age=0"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",
        "GET"
      );

      return fail(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Method not allowed. Use GET."
      );
    }

    try {
      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        const seconds =
          Number.isSafeInteger(
            limit?.retryAfter
          ) &&
          limit.retryAfter > 0
            ? limit.retryAfter
            : 60;

        res.setHeader(
          "Retry-After",
          String(seconds)
        );

        return fail(
          res,
          429,
          "RATE_LIMITED",
          "Too many availability requests. Please try again shortly.",
          {
            retryAfter:
              seconds,
          }
        );
      }

      const stateCode =
        requestedState(req);

      if (!stateCode) {
        return fail(
          res,
          400,
          "INVALID_FOUNDER_STATE",
          INVALID_STATE_MESSAGE
        );
      }

      const data = publicSnapshot(
        await bounded(
          getAvailability(stateCode)
        ),
        stateCode
      );

      return res.status(200).json({
        success: true,
        ok: true,

        data,

        message:
          "Founder availability checked. A spot is reserved only through checkout.",
      });
    } catch {
      // Missing tables, permissions, timeouts and provider details
      // are never exposed as fabricated availability or raw errors.
      if (
        !res.headersSent &&
        !res.writableEnded
      ) {
        return fail(
          res,
          503,
          "FOUNDER_AVAILABILITY_UNAVAILABLE",
          "Founder availability is temporarily unavailable. Please try again."
        );
      }
    }
  };
}

export default createFounderAvailabilityHandler();