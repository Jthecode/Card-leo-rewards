/**
 * Card Leo Rewards — File 6: server-only founder operations.
 *
 * Member IDs must come from File 5's authenticated context
 * or a verified webhook.
 *
 * Checkout redirects, browser amounts and browser "paid" flags
 * grant no access.
 *
 * This module retrieves Stripe records.
 * It does not create charges or refunds.
 */

import {
  PROGRAM_RULES,
  normalizeStateCode,
} from "./program-rules.js";

import {
  createMemberEntitlements,
  MemberAccessError,
} from "./member-entitlements.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OCCUPIED = Object.freeze([
  "held",
  "checkout_created",
  "payment_pending",
  "paid",
]);

const text = (value) =>
  typeof value === "string" ? value.trim() : "";

export class FoundersError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "FoundersError";
    this.status = status;
    this.code = code;
  }
}

function failure(status, code, message) {
  return new FoundersError(
    status,
    code,
    message
  );
}

function unavailable() {
  return failure(
    503,
    "FOUNDERS_UNAVAILABLE",
    "Founder membership services are temporarily unavailable."
  );
}

function uuid(value, label) {
  const id = text(value);

  if (!UUID.test(id)) {
    throw failure(
      400,
      "INVALID_FOUNDER_IDENTIFIER",
      `${label} must be a valid ID.`
    );
  }

  return id.toLowerCase();
}

function stateCode(value) {
  try {
    return normalizeStateCode(value);
  } catch {
    throw failure(
      400,
      "INVALID_FOUNDER_STATE",
      "Select one of the 50 US states."
    );
  }
}

function providerId(value, prefix) {
  const id = text(
    typeof value === "object" && value
      ? value.id
      : value
  );

  if (
    !id.startsWith(prefix) ||
    !/^[A-Za-z0-9_]+$/.test(id) ||
    id.length > 200
  ) {
    throw failure(
      400,
      "INVALID_STRIPE_IDENTIFIER",
      "A valid Stripe identifier is required."
    );
  }

  return id;
}

export function buildFounderCheckoutMetadata({
  memberId,
  reservationId,
  stateCode: state,
}) {
  return Object.freeze({
    cardleo_membership_type: "founder",

    signup_id: uuid(
      memberId,
      "Member"
    ),

    founder_reservation_id: uuid(
      reservationId,
      "Reservation"
    ),

    founder_state_code: stateCode(state),
  });
}

function reservationSafe(row) {
  return Object.freeze({
    id: row.id,
    memberId: row.signup_id,
    stateCode: row.state_code,
    seatNumber: row.seat_number,
    status: row.status,

    checkoutSessionId:
      row.stripe_checkout_session_id || null,

    expiresAt: row.expires_at,
    paidAt: row.paid_at || null,
  });
}

function databaseFailure(error) {
  const messages = {
    CLR_PROCESSING_DISABLED: [
      503,
      "FOUNDER_CHECKOUT_DISABLED",
      "Founder checkout is not enabled yet.",
    ],

    CLR_STATE_FOUNDER_CAP_REACHED: [
      409,
      "FOUNDER_STATE_FULL",
      "All founder spaces in this state are occupied.",
    ],

    CLR_FOUNDER_STATE_IS_PERMANENT: [
      409,
      "FOUNDER_STATE_PERMANENT",
      "Your founder enrollment state cannot be changed.",
    ],

    CLR_IDEMPOTENCY_CONFLICT: [
      409,
      "FOUNDER_REQUEST_CONFLICT",
      "This request identifier has already been used for a different request.",
    ],

    CLR_CHECKOUT_CANNOT_BE_ATTACHED: [
      409,
      "FOUNDER_RESERVATION_REVIEW_REQUIRED",
      "This reservation cannot accept a new checkout. Please retry or contact support.",
    ],

    CLR_FOUNDER_RESERVATION_REQUIRES_REVIEW: [
      409,
      "FOUNDER_RESERVATION_REVIEW_REQUIRED",
      "This founder payment requires reservation review.",
    ],

    CLR_VERIFY_UNPAID_CHECKOUT_BEFORE_RELEASING_SEAT: [
      409,
      "FOUNDER_RESERVATION_NOT_RELEASABLE",
      "Stripe has not confirmed that this reservation can be released.",
    ],

    CLR_PAYMENT_IDENTITY_CONFLICT: [
      409,
      "FOUNDER_PAYMENT_CONFLICT",
      "This payment does not match the founder reservation.",
    ],

    CLR_STRIPE_MODE_NOT_CONFIGURED_OR_MISMATCHED: [
      503,
      "FOUNDER_STRIPE_MODE_MISMATCH",
      "The founder payment environment needs configuration.",
    ],
  };

  if (Object.hasOwn(messages, error?.message)) {
    return failure(
      ...messages[error.message]
    );
  }

  if (error?.code === "P0002") {
    return failure(
      404,
      "FOUNDER_RESERVATION_NOT_FOUND",
      "Founder reservation not found."
    );
  }

  if (error?.code === "23505") {
    return failure(
      409,
      "FOUNDER_RECORD_CONFLICT",
      "This founder record conflicts with an existing reservation or payment."
    );
  }

  return unavailable();
}

async function withDeadline(
  request,
  timeoutMs
) {
  let timer;

  try {
    return await Promise.race([
      Promise.resolve(request),

      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(unavailable()),
          timeoutMs
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createFoundersService({
  env = process.env,

  getClient = async () =>
    (await import("./supabase-admin.js"))
      .supabaseAdmin,

  getStripe = async (key) => {
    const {
      default: Stripe,
    } = await import("stripe");

    return new Stripe(key, {
      timeout: 8000,
      maxNetworkRetries: 0,
    });
  },

  now = () => Date.now(),

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid founder lookup timeout."
    );
  }

  const members = createMemberEntitlements({
    env,
    getClient,
    now,
    timeoutMs,
  });

  function currentTime() {
    const value = now();

    if (!Number.isFinite(value)) {
      throw unavailable();
    }

    return value;
  }

  async function clientFor() {
    return withDeadline(
      getClient(),
      timeoutMs
    );
  }

  async function read(query) {
    const result = await withDeadline(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      ),
      timeoutMs
    );

    if (result.error) {
      throw unavailable();
    }

    return result.data;
  }

  async function rpc(
    client,
    name,
    parameters
  ) {
    const result = await withDeadline(
      client
        .rpc(name, parameters)
        .abortSignal(
          AbortSignal.timeout(timeoutMs)
        ),
      timeoutMs
    );

    if (result.error) {
      throw databaseFailure(result.error);
    }

    if (result.data == null) {
      throw unavailable();
    }

    return result.data;
  }

  async function stripeFor(client) {
    const key = text(
      env.STRIPE_SECRET_KEY
    );

    const match =
      /^(?:sk|rk)_(test|live)_.+$/.exec(key);

    if (!match) {
      throw failure(
        503,
        "FOUNDER_STRIPE_NOT_CONFIGURED",
        "Founder payment services need configuration."
      );
    }

    const config = await read(
      client
        .from("clr_program_configuration")
        .select("expected_stripe_livemode")
        .eq("id", 1)
        .maybeSingle()
    );

    const livemode = match[1] === "live";

    if (
      typeof config?.expected_stripe_livemode !==
        "boolean" ||
      config.expected_stripe_livemode !== livemode
    ) {
      throw failure(
        503,
        "FOUNDER_STRIPE_MODE_MISMATCH",
        "The founder payment environment needs configuration."
      );
    }

    return {
      stripe: await withDeadline(
        getStripe(key),
        timeoutMs
      ),

      livemode,
    };
  }

  async function ownedReservation(
    client,
    memberId,
    reservationId
  ) {
    const owner = uuid(
      memberId,
      "Member"
    );

    const id = uuid(
      reservationId,
      "Reservation"
    );

    const row = await read(
      client
        .from("clr_founder_reservations")
        .select("*")
        .eq("id", id)
        .eq("signup_id", owner)
        .maybeSingle()
    );

    if (
      !row ||
      row.id !== id ||
      row.signup_id !== owner
    ) {
      throw failure(
        404,
        "FOUNDER_RESERVATION_NOT_FOUND",
        "Founder reservation not found."
      );
    }

    return row;
  }

  function checkMetadata(
    metadata,
    reservation
  ) {
    const expected =
      buildFounderCheckoutMetadata({
        memberId: reservation.signup_id,
        reservationId: reservation.id,
        stateCode: reservation.state_code,
      });

    if (
      !metadata ||
      Object.entries(expected).some(
        ([key, value]) =>
          metadata[key] !== value
      )
    ) {
      throw failure(
        409,
        "FOUNDER_CHECKOUT_MISMATCH",
        "Stripe checkout does not match this founder reservation."
      );
    }
  }

  function checkSession(
    session,
    reservation,
    expectedId,
    livemode
  ) {
    if (
      session?.id !== expectedId ||
      session.object !== "checkout.session" ||
      session.mode !== "payment" ||
      session.livemode !== livemode ||
      session.currency !== PROGRAM_RULES.currency ||
      session.amount_total !==
        PROGRAM_RULES.founder.purchaseCents ||
      session.client_reference_id !==
        reservation.signup_id ||
      session.subscription != null
    ) {
      throw failure(
        409,
        "FOUNDER_CHECKOUT_MISMATCH",
        "Stripe checkout does not match this founder reservation."
      );
    }

    if (
      reservation.stripe_checkout_session_id &&
      reservation.stripe_checkout_session_id !==
        session.id
    ) {
      throw failure(
        409,
        "FOUNDER_CHECKOUT_MISMATCH",
        "A different checkout already belongs to this reservation."
      );
    }

    checkMetadata(
      session.metadata,
      reservation
    );
  }

  function safe(operation) {
    return async (...args) => {
      try {
        return await operation(...args);
      } catch (error) {
        if (error instanceof FoundersError) {
          throw error;
        }

        if (error instanceof MemberAccessError) {
          throw failure(
            error.status,
            error.code,
            error.message
          );
        }

        if (error?.code === "resource_missing") {
          throw failure(
            404,
            "FOUNDER_STRIPE_RECORD_NOT_FOUND",
            "The Stripe checkout or payment could not be found."
          );
        }

        // Provider responses can contain sensitive details.
        throw unavailable();
      }
    };
  }

  const getFounderAvailability = safe(
    async (state) => {
      const normalized = stateCode(state);
      const client = await clientFor();

      /*
       * A state has at most 100 occupied seats.
       * One query gives one availability snapshot.
       * Actual reservation enforcement happens in the database RPC.
       */
      const rows = await read(
        client
          .from("clr_founder_reservations")
          .select("status")
          .eq("state_code", normalized)
          .in("status", OCCUPIED)
          .limit(
            PROGRAM_RULES.founder.maximumPerState + 1
          )
      );

      if (
        !Array.isArray(rows) ||
        rows.length >
          PROGRAM_RULES.founder.maximumPerState ||
        rows.some(
          (row) =>
            !OCCUPIED.includes(row.status)
        )
      ) {
        throw unavailable();
      }

      const paid = rows.filter(
        (row) => row.status === "paid"
      ).length;

      return Object.freeze({
        stateCode: normalized,

        maximumFounders:
          PROGRAM_RULES.founder.maximumPerState,

        paidFounders: paid,

        reservedSpots:
          rows.length - paid,

        availableSpots:
          PROGRAM_RULES.founder.maximumPerState -
          rows.length,

        canReserve:
          rows.length <
          PROGRAM_RULES.founder.maximumPerState,

        soldOut:
          paid ===
          PROGRAM_RULES.founder.maximumPerState,

        founderPriceCents:
          PROGRAM_RULES.founder.purchaseCents,

        monthlyChargeCents: 0,

        lifetimeMembership: true,

        recruitingAllowed: true,

        poolPayoutIntervalMonths:
          PROGRAM_RULES.pool.payoutIntervalMonths,

        checkedAt: new Date(
          currentTime()
        ).toISOString(),
      });
    }
  );

  const getFounderReservation = safe(
    async ({
      memberId,
      reservationId,
    }) => {
      return reservationSafe(
        await ownedReservation(
          await clientFor(),
          memberId,
          reservationId
        )
      );
    }
  );

  const reserveFounderSpot = safe(
    async ({
      memberId,
      stateCode: state,
      idempotencyKey,
    }) => {
      const id = uuid(
        memberId,
        "Member"
      );

      const normalized = stateCode(state);
      const key = text(idempotencyKey);

      if (
        !/^[A-Za-z0-9:_-]{8,150}$/.test(key)
      ) {
        throw failure(
          400,
          "INVALID_FOUNDER_REQUEST_KEY",
          "A stable founder request identifier is required."
        );
      }

      const row = await rpc(
        await clientFor(),
        "clr_reserve_founder",
        {
          p_signup_id: id,

          p_state_code: normalized,

          p_idempotency_key:
            `founder:${id}:${key}`,

          p_expires_at: new Date(
            currentTime() +
              60 * 60 * 1000
          ).toISOString(),
        }
      );

      if (
        row.signup_id !== id ||
        row.state_code !== normalized
      ) {
        throw unavailable();
      }

      if (
        ["expired", "failed"].includes(
          row.status
        )
      ) {
        throw failure(
          409,
          "FOUNDER_REQUEST_EXPIRED",
          "Start a new founder request with a new request identifier."
        );
      }

      return reservationSafe(row);
    }
  );

  const getFounderPrice = safe(
    async () => {
      const configuredPrice = text(
        env.CARDLEO_FOUNDER_PRICE_ID
      );

      if (
        !/^price_[A-Za-z0-9_]+$/.test(
          configuredPrice
        ) ||
        configuredPrice.length > 200
      ) {
        throw failure(
          503,
          "FOUNDER_PRICE_NOT_CONFIGURED",
          "The one-time founder price needs configuration."
        );
      }

      const priceId = configuredPrice;

      const {
        stripe,
        livemode,
      } = await stripeFor(
        await clientFor()
      );

      let price;

      try {
        price = await withDeadline(
          stripe.prices.retrieve(priceId),
          timeoutMs
        );
      } catch (error) {
        if (
          error?.code === "resource_missing"
        ) {
          throw failure(
            503,
            "FOUNDER_PRICE_NOT_CONFIGURED",
            "The founder price could not be found in the configured Stripe account."
          );
        }

        throw error;
      }

      if (
        price.id !== priceId ||
        price.active !== true ||
        price.livemode !== livemode ||
        price.currency !== PROGRAM_RULES.currency ||
        price.unit_amount !==
          PROGRAM_RULES.founder.purchaseCents ||
        price.type !== "one_time" ||
        price.recurring != null ||
        price.billing_scheme !== "per_unit"
      ) {
        throw failure(
          503,
          "FOUNDER_PRICE_MISMATCH",
          "The founder price must be an active, one-time $1,000 USD price in the configured Stripe environment."
        );
      }

      return Object.freeze({
        priceId,
        amountCents: price.unit_amount,
        currency: price.currency,
        livemode,
      });
    }
  );

  const attachFounderCheckout = safe(
    async ({
      memberId,
      reservationId,
      checkoutSessionId,
    }) => {
      const id = providerId(
        checkoutSessionId,
        "cs_"
      );

      const client = await clientFor();

      const reservation =
        await ownedReservation(
          client,
          memberId,
          reservationId
        );

      const {
        stripe,
        livemode,
      } = await stripeFor(client);

      const session = await withDeadline(
        stripe.checkout.sessions.retrieve(id),
        timeoutMs
      );

      checkSession(
        session,
        reservation,
        id,
        livemode
      );

      if (
        reservation.stripe_checkout_session_id === id
      ) {
        return reservationSafe(reservation);
      }

      if (
        !["open", "complete"].includes(
          session.status
        ) ||
        !Number.isSafeInteger(
          session.expires_at
        ) ||
        session.expires_at * 1000 <=
          currentTime()
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_REVIEW_REQUIRED",
          "This checkout needs reservation review before it can be attached."
        );
      }

      const row = await rpc(
        client,
        "clr_attach_founder_checkout",
        {
          p_reservation_id:
            reservation.id,

          p_checkout_session_id: id,

          p_provider_expires_at: new Date(
            session.expires_at * 1000
          ).toISOString(),
        }
      );

      return reservationSafe(row);
    }
  );

  const releaseExpiredFounderReservation = safe(
    async ({
      memberId,
      reservationId,
    }) => {
      const client = await clientFor();

      const reservation =
        await ownedReservation(
          client,
          memberId,
          reservationId
        );

      if (
        !reservation.stripe_checkout_session_id ||
        reservation.status === "paid"
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_NOT_RELEASABLE",
          "This reservation requires review before it can be released."
        );
      }

      const {
        stripe,
        livemode,
      } = await stripeFor(client);

      const session = await withDeadline(
        stripe.checkout.sessions.retrieve(
          reservation.stripe_checkout_session_id
        ),
        timeoutMs
      );

      checkSession(
        session,
        reservation,
        reservation.stripe_checkout_session_id,
        livemode
      );

      if (
        session.status !== "expired" ||
        session.payment_status !== "unpaid"
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_NOT_RELEASABLE",
          "Stripe has not confirmed an expired, unpaid checkout."
        );
      }

      await rpc(
        client,
        "clr_expire_founder_reservation",
        {
          p_reservation_id:
            reservation.id,

          p_checkout_session_id:
            session.id,

          p_verified_provider_status:
            session.status,

          p_verified_payment_status:
            session.payment_status,
        }
      );

      return Object.freeze({
        reservationId: reservation.id,
        released: true,
      });
    }
  );

  const confirmFounderPayment = safe(
    async ({
      memberId,
      reservationId,
      checkoutSessionId,
      stripeEventId,
    }) => {
      const id = providerId(
        checkoutSessionId,
        "cs_"
      );

      const client = await clientFor();

      const reservation =
        await ownedReservation(
          client,
          memberId,
          reservationId
        );

      const {
        stripe,
        livemode,
      } = await stripeFor(client);

      const session = await withDeadline(
        stripe.checkout.sessions.retrieve(id),
        timeoutMs
      );

      checkSession(
        session,
        reservation,
        id,
        livemode
      );

      if (
        session.status !== "complete" ||
        session.payment_status !== "paid"
      ) {
        throw failure(
          409,
          "FOUNDER_PAYMENT_NOT_PAID",
          "The founder checkout has not completed payment."
        );
      }

      if (
        reservation.stripe_checkout_session_id !== id
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_REVIEW_REQUIRED",
          "The paid checkout must be attached to its reservation before activation."
        );
      }

      const intentId = providerId(
        session.payment_intent,
        "pi_"
      );

      const intent = await withDeadline(
        stripe.paymentIntents.retrieve(
          intentId,
          {
            expand: ["latest_charge"],
          }
        ),
        timeoutMs
      );

      if (
        intent.id !== intentId ||
        intent.object !== "payment_intent" ||
        intent.livemode !== livemode ||
        intent.currency !== PROGRAM_RULES.currency ||
        intent.amount !==
          PROGRAM_RULES.founder.purchaseCents ||
        intent.amount_received !==
          PROGRAM_RULES.founder.purchaseCents ||
        intent.status !== "succeeded"
      ) {
        throw failure(
          409,
          "FOUNDER_PAYMENT_NOT_VERIFIED",
          "The founder payment could not be verified."
        );
      }

      checkMetadata(
        intent.metadata,
        reservation
      );

      const charge =
        typeof intent.latest_charge === "string"
          ? await withDeadline(
              stripe.charges.retrieve(
                providerId(
                  intent.latest_charge,
                  "ch_"
                )
              ),
              timeoutMs
            )
          : intent.latest_charge;

      if (
        !charge ||
        charge.object !== "charge" ||
        charge.livemode !== livemode ||
        providerId(
          charge.payment_intent,
          "pi_"
        ) !== intentId ||
        charge.currency !== PROGRAM_RULES.currency ||
        charge.amount !==
          PROGRAM_RULES.founder.purchaseCents ||
        charge.amount_captured !==
          PROGRAM_RULES.founder.purchaseCents ||
        charge.paid !== true ||
        charge.captured !== true ||
        charge.refunded !== false ||
        charge.amount_refunded !== 0 ||
        charge.disputed !== false
      ) {
        throw failure(
          409,
          "FOUNDER_CAPTURE_NOT_VERIFIED",
          "The founder payment capture, refund, or dispute status needs verification."
        );
      }

      /*
       * Use a Stripe-retrieved paid Checkout event for payment time.
       *
       * Charge.created can be an earlier authorization.
       * Browser timestamps and receipt time must not move a
       * founder into the wrong pool period.
       */
      const eventId = providerId(
        stripeEventId,
        "evt_"
      );

      const event = await withDeadline(
        stripe.events.retrieve(eventId),
        timeoutMs
      );

      const eventSession =
        event?.data?.object;

      if (
        event.id !== eventId ||
        event.object !== "event" ||
        event.livemode !== livemode ||

        ![
          "checkout.session.completed",
          "checkout.session.async_payment_succeeded",
        ].includes(event.type) ||

        eventSession?.id !== id ||
        eventSession.object !== "checkout.session" ||
        eventSession.payment_status !== "paid" ||

        text(
          typeof eventSession.payment_intent === "object"
            ? eventSession.payment_intent?.id
            : eventSession.payment_intent
        ) !== intentId ||

        !Number.isSafeInteger(event.created) ||
        event.created <= 0 ||
        event.created * 1000 >
          currentTime() + 300000
      ) {
        throw failure(
          409,
          "FOUNDER_PAYMENT_EVENT_NOT_VERIFIED",
          "The founder payment event could not be verified."
        );
      }

      checkMetadata(
        eventSession.metadata,
        reservation
      );

      const data = await rpc(
        client,
        "clr_confirm_founder_payment",
        {
          p_reservation_id:
            reservation.id,

          p_checkout_session_id:
            session.id,

          p_payment_intent_id:
            intent.id,

          p_collected_cents:
            intent.amount_received,

          p_currency:
            intent.currency,

          p_livemode:
            intent.livemode,

          p_paid_at: new Date(
            event.created * 1000
          ).toISOString(),
        }
      );

      const context =
        await members.getMemberEntitlements(
          reservation.signup_id
        );

      return Object.freeze({
        paymentId:
          data.payment?.id || null,

        duplicate:
          data.duplicate === true,

        active:
          data.active === true &&
          context.entitlements.membershipActive,

        memberId:
          reservation.signup_id,

        stateCode:
          reservation.state_code,

        seatNumber:
          reservation.seat_number,

        entitlements:
          context.entitlements,
      });
    }
  );

  const getFounderStatus = safe(
    async (memberId) => {
      const context =
        await members.getMemberEntitlements(
          uuid(memberId, "Member")
        );

      return context.entitlements.membershipType ===
        "founder"
        ? context.entitlements
        : null;
    }
  );

  return Object.freeze({
    getFounderAvailability,
    getFounderReservation,
    reserveFounderSpot,
    getFounderPrice,
    attachFounderCheckout,
    releaseExpiredFounderReservation,
    confirmFounderPayment,
    getFounderStatus,
  });
}

const defaultService =
  createFoundersService();

export const getFounderAvailability =
  defaultService.getFounderAvailability;

export const getFounderReservation =
  defaultService.getFounderReservation;

export const reserveFounderSpot =
  defaultService.reserveFounderSpot;

export const getFounderPrice =
  defaultService.getFounderPrice;

export const attachFounderCheckout =
  defaultService.attachFounderCheckout;

export const releaseExpiredFounderReservation =
  defaultService.releaseExpiredFounderReservation;

export const confirmFounderPayment =
  defaultService.confirmFounderPayment;

export const getFounderStatus =
  defaultService.getFounderStatus;

export default defaultService;