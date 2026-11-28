/**
 * File 69 — tests/founders.integration.test.mjs
 * Run: node --test tests/founders.integration.test.mjs
 * Local module integration: actual checkout, founders and entitlement services.
 * Stripe, Auth and database/RPC behavior are mocked with shared state.
 * No real credentials, SDK clients, database writes or money movements.
 * Mock cap/idempotency behavior is NOT proof of PostgreSQL locking, RLS,
 * webhook signatures/delivery, Stripe sandbox checkout or provider settlement.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFounderCheckoutHandler } from '../api/founders/create-checkout-session.js';
import { createFoundersService, FoundersError } from '../lib/founders.js';
import { createMemberEntitlements } from '../lib/member-entitlements.js';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MEMBER = uuid(1), AUTH = uuid(2), OTHER = uuid(3);
const NOW = Date.parse('2026-11-27T15:00:00.000Z');
const BODY = { stateCode: 'FL', idempotencyKey: 'founder-test-0001' };
const OCCUPIED = ['held', 'checkout_created', 'payment_pending', 'paid'];
const clone = value => structuredClone(value);
const failRpc = message => ({ data: null, error: { message, code: 'P0001' } });
const errorIs = (status, code) => error => error instanceof FoundersError &&
  error.status === status && (!code || error.code === code);

function fixture(options = {}) {
  const s = {
    calls: [], reservations: [], payments: [], memberships: [], requests: new Map(),
    sessions: new Map(), providerKeys: new Map(), creations: 0,
    failAttach: false, failConfirmation: false, failEntitlementRead: false,
    config: { id: 1, financial_processing_enabled: true, expected_stripe_livemode: false },
    member: {
      id: MEMBER, portal_user_id: AUTH, first_name: 'Test', last_name: 'Founder',
      email: 'founder@example.invalid', state: 'FL', status: 'pending',
      payment_status: 'unpaid', membership_status: 'payment_pending', notes: null,
      password_hash: 'PRIVATE_PASSWORD_HASH',
    },
    price: {
      id: 'price_founder', active: true, livemode: false, currency: 'usd',
      unit_amount: 100000, type: 'one_time', recurring: null, billing_scheme: 'per_unit',
    },
    intent: null, charge: null, event: null,
  };

  for (let i = 1; i <= (options.occupied || 0); i++) {
    s.reservations.push({
      id: uuid(100 + i), signup_id: uuid(200 + i),
      state_code: 'FL', seat_number: i, status: options.occupiedStatus || 'held',
      created_at: new Date(NOW).toISOString(),
      expires_at: new Date(NOW + 3600000).toISOString(),
    });
  }

  const client = {
    auth: {
      async getUser(token) {
        s.calls.push(['auth', token === 'test-member-token' ? 'valid' : 'invalid']);

        return token === 'test-member-token'
          ? {
              data: {
                user: {
                  id: AUTH,
                  email: s.member.email,
                  email_confirmed_at: new Date(NOW).toISOString(),
                },
              },
              error: null,
            }
          : { data: { user: null }, error: { status: 401 } };
      },
    },

    from(table) {
      const filters = [], memberships = [];
      let single = false, limit = Infinity;

      const q = {
        select() { return q; },
        eq(key, value) { filters.push([key, value]); return q; },
        in(key, values) { memberships.push([key, values]); return q; },
        limit(value) { limit = value; return q; },
        maybeSingle() { single = true; return q; },

        async abortSignal() {
          s.calls.push(['read', table]);

          if (s.failEntitlementRead && table === 'clr_founder_memberships') {
            return failRpc('PRIVATE_DB_ERROR');
          }

          const tables = {
            signups: [s.member],
            clr_program_configuration: [s.config],
            clr_founder_reservations: s.reservations,
            clr_founder_memberships: s.memberships,
            clr_payments: s.payments,
          };

          if (!Object.hasOwn(tables, table)) {
            throw Error('Unexpected table');
          }

          const rows = tables[table].filter(row =>
            filters.every(([k, v]) => row[k] === v) &&
            memberships.every(([k, values]) => values.includes(row[k]))
          ).slice(0, limit);

          return {
            data: clone(single ? rows[0] || null : rows),
            error: null,
          };
        },
      };

      return q;
    },

    rpc(name, args) {
      s.calls.push(['rpc', name, clone(args)]);

      return {
        async abortSignal() {
          if (!s.config.financial_processing_enabled) {
            return failRpc('CLR_PROCESSING_DISABLED');
          }

          if (name === 'clr_reserve_founder') {
            const previous = s.requests.get(args.p_idempotency_key);

            if (previous) {
              return previous.state_code === args.p_state_code &&
                previous.signup_id === args.p_signup_id
                ? { data: clone(previous), error: null }
                : failRpc('CLR_IDEMPOTENCY_CONFLICT');
            }

            const occupied = s.reservations.filter(
              r => OCCUPIED.includes(r.status)
            );

            const owned = occupied.find(
              r => r.signup_id === args.p_signup_id
            );

            if (owned) {
              return owned.state_code === args.p_state_code
                ? { data: clone(owned), error: null }
                : failRpc('CLR_FOUNDER_STATE_IS_PERMANENT');
            }

            const taken = new Set(
              occupied
                .filter(r => r.state_code === args.p_state_code)
                .map(r => r.seat_number)
            );

            let seat = 1;
            while (taken.has(seat) && seat <= 100) seat++;

            if (seat > 100) {
              return failRpc('CLR_STATE_FOUNDER_CAP_REACHED');
            }

            const row = {
              id: uuid(1000 + s.reservations.length),
              signup_id: args.p_signup_id,
              state_code: args.p_state_code,
              seat_number: seat,
              status: 'held',
              stripe_checkout_session_id: null,
              created_at: new Date(NOW).toISOString(),
              expires_at: args.p_expires_at,
              paid_at: null,
            };

            s.reservations.push(row);
            s.requests.set(args.p_idempotency_key, row);

            return { data: clone(row), error: null };
          }

          const row = s.reservations.find(
            r => r.id === args.p_reservation_id
          );

          if (!row) {
            return { data: null, error: { code: 'P0002' } };
          }

          if (name === 'clr_attach_founder_checkout') {
            if (s.failAttach) {
              return failRpc('PRIVATE_ATTACH_FAILURE');
            }

            row.stripe_checkout_session_id = args.p_checkout_session_id;
            row.expires_at = args.p_provider_expires_at;
            row.status = 'checkout_created';

            return { data: clone(row), error: null };
          }

          if (name === 'clr_expire_founder_reservation') {
            row.status = 'expired';
            return { data: true, error: null };
          }

          if (name === 'clr_confirm_founder_payment') {
            if (s.failConfirmation) {
              return failRpc('PRIVATE_CONFIRMATION_FAILURE');
            }

            let payment = s.payments.find(
              p => p.stripe_payment_intent_id === args.p_payment_intent_id
            );

            const duplicate = !!payment;

            if (!payment) {
              payment = {
                id: uuid(5000 + s.payments.length),
                signup_id: row.signup_id,
                payment_kind: 'founder',
                status: 'paid',
                currency: args.p_currency,
                livemode: args.p_livemode,
                expected_cents: 100000,
                collected_cents: args.p_collected_cents,
                refunded_cents: 0,
                paid_at: args.p_paid_at,
                stripe_payment_intent_id: args.p_payment_intent_id,
                stripe_checkout_session_id: args.p_checkout_session_id,
              };

              s.payments.push(payment);
              row.status = 'paid';
              row.paid_at = args.p_paid_at;

              s.memberships.push({
                signup_id: row.signup_id,
                reservation_id: row.id,
                state_code: row.state_code,
                seat_number: row.seat_number,
                payment_id: payment.id,
                status: 'active',
                purchase_cents: 100000,
                activated_at: args.p_paid_at,
              });
            }

            return {
              data: {
                payment: clone(payment),
                duplicate,
                active: payment.status === 'paid' &&
                  s.memberships.some(
                    f => f.payment_id === payment.id && f.status === 'active'
                  ),
              },
              error: null,
            };
          }

          throw Error('Unexpected RPC');
        },
      };
    },
  };

  const stripe = {
    prices: {
      async retrieve(id) {
        s.calls.push(['price', id]);
        return clone(s.price);
      },
    },

    checkout: {
      sessions: {
        async create(params, opts) {
          s.calls.push(['create', clone(params), clone(opts)]);

          if (s.providerKeys.has(opts.idempotencyKey)) {
            return clone(s.providerKeys.get(opts.idempotencyKey));
          }

          const session = {
            id: `cs_founder${++s.creations}`,
            object: 'checkout.session',
            mode: params.mode,
            currency: 'usd',
            livemode: false,
            amount_total: 100000,
            subscription: null,
            client_reference_id: params.client_reference_id,
            metadata: clone(params.metadata),
            expires_at: params.expires_at,
            status: 'open',
            payment_status: 'unpaid',
            payment_intent: null,
            url: 'https://checkout.stripe.com/c/pay/founder_test',
          };

          s.sessions.set(session.id, session);
          s.providerKeys.set(opts.idempotencyKey, session);

          return clone(session);
        },

        async retrieve(id) {
          s.calls.push(['session', id]);
          return clone(s.sessions.get(id));
        },
      },
    },

    paymentIntents: {
      async retrieve(id) {
        s.calls.push(['intent', id]);
        return clone(s.intent);
      },
    },

    charges: {
      async retrieve(id) {
        s.calls.push(['charge', id]);
        return clone(s.charge);
      },
    },

    events: {
      async retrieve(id) {
        s.calls.push(['event', id]);
        return clone(s.event);
      },
    },
  };

  const env = {
    STRIPE_SECRET_KEY: 'sk_test_mock_only',
    CARDLEO_FOUNDER_PRICE_ID: 'price_founder',
    CARDLEO_SITE_URL: 'https://www.cardleorewards.com',
  };

  const dependencies = {
    env,
    getClient: async () => client,
    getStripe: async () => stripe,
    now: () => NOW,
    timeoutMs: 200,
  };

  const members = createMemberEntitlements(dependencies);
  const founders = createFoundersService(dependencies);

  const handler = createFounderCheckoutHandler({
    ...dependencies,
    authenticate: members.getAuthenticatedMember,
    getEntitlements: members.getMemberEntitlements,
    getFounders: async () => founders,
    rateLimit: () => ({ allowed: true }),
  });

  async function checkout(body = BODY, extra = {}) {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(n) { this.statusCode = n; return this; },
      json(value) {
        this.body = value;
        this.headersSent = true;
        this.writableEnded = true;
        return this;
      },
    };

    await handler({
      method: 'POST',
      headers: {
        authorization: 'Bearer test-member-token',
        origin: 'https://www.cardleorewards.com',
      },
      body,
      ...extra,
    }, res);

    return res;
  }

  function markPaid(sessionId) {
    const session = s.sessions.get(sessionId);

    session.status = 'complete';
    session.payment_status = 'paid';
    session.payment_intent = 'pi_founder';
    session.url = null;

    s.charge = {
      id: 'ch_founder',
      object: 'charge',
      livemode: false,
      currency: 'usd',
      payment_intent: 'pi_founder',
      amount: 100000,
      amount_captured: 100000,
      paid: true,
      captured: true,
      refunded: false,
      amount_refunded: 0,
      disputed: false,
      created: NOW / 1000 - 3600,
    };

    s.intent = {
      id: 'pi_founder',
      object: 'payment_intent',
      livemode: false,
      currency: 'usd',
      amount: 100000,
      amount_received: 100000,
      status: 'succeeded',
      metadata: clone(session.metadata),
      latest_charge: clone(s.charge),
      client_secret: 'PRIVATE_CLIENT_SECRET',
    };

    s.event = {
      id: 'evt_founder',
      object: 'event',
      livemode: false,
      type: 'checkout.session.completed',
      created: NOW / 1000,
      data: { object: clone(session) },
    };
  }

  const confirm = data => founders.confirmFounderPayment({
    memberId: MEMBER,
    reservationId: data.reservationId,
    checkoutSessionId: data.checkoutSessionId,
    stripeEventId: 'evt_founder',
  });

  return { s, members, founders, checkout, markPaid, confirm };
}

const rpcCalls = (f, name) => f.s.calls.filter(
  c => c[0] === 'rpc' && (!name || c[1] === name)
);

async function opened(f) {
  const res = await f.checkout();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function activated(f) {
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);
  const result = await f.confirm(data);
  return { data, result };
}

test('checkout -> reservation -> provider retrieval -> confirmation -> lifetime entitlement', async () => {
  const f = fixture();
  const before = await f.members.getMemberEntitlements(MEMBER);

  assert.equal(before.entitlements.canUseBenefits, false);

  const data = await opened(f);
  assert.equal(data.membershipActivated, false);

  assert.equal(
    (await f.members.getMemberEntitlements(MEMBER))
      .entitlements.isLifetimeFounder,
    false
  );

  f.markPaid(data.checkoutSessionId);
  const result = await f.confirm(data);

  assert.equal(result.active, true);
  assert.equal(result.entitlements.isLifetimeFounder, true);
  assert.equal(result.entitlements.canUseBenefits, true);
  assert.equal(result.entitlements.canRecruit, true);
  assert.equal(result.entitlements.canEarnReferralRewards, true);
  assert.equal(result.entitlements.canEarnRecruitmentBonuses, true);
  assert.equal(result.entitlements.requiresMonthlyPayment, false);
  assert.equal(result.entitlements.monthlyChargeCents, 0);
  assert.equal(f.s.payments.length, 1);
  assert.equal(f.s.memberships.length, 1);
});

test('one-time checkout has one $1,000 price and no enrollment/monthly subscription', async () => {
  const f = fixture();
  const data = await opened(f);
  const params = f.s.calls.find(c => c[0] === 'create')[1];

  assert.equal(params.mode, 'payment');
  assert.deepEqual(params.line_items, [
    { price: 'price_founder', quantity: 1 },
  ]);
  assert.equal(params.subscription_data, undefined);
  assert.equal(data.amountCents, 100000);
  assert.equal(data.monthlyChargeCents, 0);
  assert.equal(params.allow_promotion_codes, false);
  assert.deepEqual(
    params.payment_intent_data.metadata,
    params.metadata
  );
});

test('actual member authentication rejects invalid bearer before a reservation or checkout', async () => {
  const f = fixture();

  const res = await f.checkout(BODY, {
    headers: { authorization: 'Bearer wrong' },
  });

  assert.equal(res.statusCode, 401);
  assert.equal(rpcCalls(f).length, 0);
  assert.equal(f.s.creations, 0);
});

test('browser amount, owner, seat, metadata and redirect cannot control the composed checkout', async () => {
  const f = fixture();

  const res = await f.checkout({
    ...BODY,
    memberId: OTHER,
    amount: 1,
    seatNumber: 100,
    priceId: 'price_fake',
    metadata: { signup_id: OTHER },
    successUrl: 'https://evil.example',
  });

  assert.equal(res.statusCode, 200);

  const params = f.s.calls.find(c => c[0] === 'create')[1];

  assert.equal(params.client_reference_id, MEMBER);
  assert.equal(params.metadata.signup_id, MEMBER);
  assert.equal(res.body.data.seatNumber, 1);
  assert.match(
    params.success_url,
    /^https:\/\/www.cardleorewards.com\//
  );
});

test('open/unpaid checkout and browser paid flag do not activate founder benefits', async () => {
  const f = fixture();
  const data = await opened(f);

  await assert.rejects(
    f.founders.confirmFounderPayment({
      ...data,
      memberId: MEMBER,
      reservationId: data.reservationId,
      stripeEventId: 'evt_founder',
      paid: true,
    }),
    errorIs(409, 'FOUNDER_PAYMENT_NOT_PAID')
  );

  assert.equal(
    rpcCalls(f, 'clr_confirm_founder_payment').length,
    0
  );

  assert.equal(
    (await f.members.getMemberEntitlements(MEMBER))
      .entitlements.canUseBenefits,
    false
  );
});

test('paid redirect response stays verification-pending until founder confirmation', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);

  const res = await f.checkout();

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.paymentVerificationPending, true);
  assert.equal(res.body.data.membershipActivated, false);
  assert.equal(f.s.payments.length, 0);
  assert.equal(f.s.memberships.length, 0);
});

test('request retries reuse the existing reservation and provider checkout', async () => {
  const f = fixture();
  const first = await opened(f);

  const retry = await f.checkout({
    ...BODY,
    idempotencyKey: 'another-valid-key',
  });

  assert.equal(retry.statusCode, 200);
  assert.equal(
    retry.body.data.reservationId,
    first.reservationId
  );
  assert.equal(
    retry.body.data.checkoutSessionId,
    first.checkoutSessionId
  );
  assert.equal(f.s.creations, 1);
});

test('failed attachment retains the seat and retry uses the same provider idempotency key', async () => {
  const f = fixture();
  f.s.failAttach = true;

  const failed = await f.checkout();

  assert.equal(failed.statusCode, 503);
  assert.equal(f.s.reservations[0].status, 'held');
  assert.equal(
    rpcCalls(f, 'clr_expire_founder_reservation').length,
    0
  );

  f.s.failAttach = false;
  await opened(f);

  assert.equal(f.s.creations, 1);

  const keys = f.s.calls
    .filter(c => c[0] === 'create')
    .map(c => c[2].idempotencyKey);

  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test('confirmation replay uses one payment and lifetime membership in the shared mock', async () => {
  const f = fixture();
  const { data, result } = await activated(f);
  const replay = await f.confirm(data);

  assert.equal(result.duplicate, false);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.paymentId, result.paymentId);
  assert.equal(f.s.payments.length, 1);
  assert.equal(f.s.memberships.length, 1);
});

test('paid founder cannot start another purchase through the checkout handler', async () => {
  const f = fixture();
  await activated(f);

  const res = await f.checkout();

  assert.equal(res.statusCode, 409);
  assert.equal(
    res.body.code,
    'FOUNDER_MEMBERSHIP_ALREADY_EXISTS'
  );
  assert.equal(f.s.creations, 1);
});

test('confirmation uses retrieved event payment time rather than earlier charge or browser time', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);

  await f.founders.confirmFounderPayment({
    memberId: MEMBER,
    reservationId: data.reservationId,
    checkoutSessionId: data.checkoutSessionId,
    stripeEventId: 'evt_founder',
    paidAt: '1900-01-01',
    amount: 1,
  });

  const params = rpcCalls(
    f,
    'clr_confirm_founder_payment'
  )[0][2];

  assert.equal(
    params.p_paid_at,
    new Date(NOW).toISOString()
  );
  assert.equal(params.p_collected_cents, 100000);
  assert.notEqual(
    params.p_paid_at,
    new Date(f.s.charge.created * 1000).toISOString()
  );
});

test('missing capture, wrong intent amount and incorrect event metadata prevent confirmation RPC', async () => {
  for (const corrupt of [
    f => { f.s.intent.amount_received = 99999; },
    f => { f.s.intent.latest_charge.captured = false; },
    f => { f.s.intent.latest_charge.amount_refunded = 1; },
    f => {
      f.s.event.data.object.metadata.founder_state_code = 'GA';
    },
    f => {
      f.s.event.data.object.payment_intent = 'pi_other';
    },
    f => { f.s.event.livemode = true; },
  ]) {
    const f = fixture();
    const data = await opened(f);
    f.markPaid(data.checkoutSessionId);
    corrupt(f);

    await assert.rejects(
      f.confirm(data),
      errorIs(409)
    );

    assert.equal(
      rpcCalls(f, 'clr_confirm_founder_payment').length,
      0
    );
    assert.equal(f.s.memberships.length, 0);
  }
});

test('another member cannot confirm a reservation even with its correct provider identifiers', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);

  await assert.rejects(
    f.founders.confirmFounderPayment({
      memberId: OTHER,
      reservationId: data.reservationId,
      checkoutSessionId: data.checkoutSessionId,
      stripeEventId: 'evt_founder',
    }),
    errorIs(404)
  );

  assert.equal(
    rpcCalls(f, 'clr_confirm_founder_payment').length,
    0
  );
});

test('database confirmation error returns no entitlement and retry reconciles the same checkout', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);
  f.s.failConfirmation = true;

  await assert.rejects(
    f.confirm(data),
    e => errorIs(503)(e) && !e.message.includes('PRIVATE')
  );

  assert.equal(f.s.memberships.length, 0);
  assert.equal(f.s.creations, 1);

  f.s.failConfirmation = false;

  assert.equal((await f.confirm(data)).active, true);
  assert.equal(f.s.creations, 1);
});

test('entitlement read failure after confirmation never reports success; retry sees the saved payment', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);
  f.s.failEntitlementRead = true;

  await assert.rejects(
    f.confirm(data),
    errorIs(503)
  );

  assert.equal(f.s.payments.length, 1);

  f.s.failEntitlementRead = false;
  const retry = await f.confirm(data);

  assert.equal(retry.duplicate, true);
  assert.equal(retry.active, true);
  assert.equal(f.s.payments.length, 1);
});

test('fresh entitlement reads refuse broken payment, reservation, state and seat proof', async () => {
  for (const corrupt of [
    f => { f.s.payments[0].collected_cents = 99999; },
    f => { f.s.payments[0].signup_id = OTHER; },
    f => {
      f.s.payments[0].stripe_checkout_session_id = 'cs_wrong';
    },
    f => { f.s.reservations[0].status = 'held'; },
    f => { f.s.memberships[0].state_code = 'GA'; },
    f => { f.s.memberships[0].seat_number = 101; },
  ]) {
    const f = fixture();
    await activated(f);
    corrupt(f);

    const context = await f.members.getMemberEntitlements(MEMBER);

    assert.equal(context.entitlements.canUseBenefits, false);
    assert.equal(context.entitlements.canRecruit, false);
    assert.equal(context.entitlements.isLifetimeFounder, false);
  }
});

test('refunded or suspended founder records cannot be restored by replaying the paid event', async () => {
  for (const kind of ['refund', 'suspension']) {
    const f = fixture();
    const { data } = await activated(f);

    if (kind === 'refund') {
      f.s.payments[0].status = 'refunded';
      f.s.payments[0].refunded_cents = 100000;
    } else {
      f.s.memberships[0].status = 'suspended';
    }

    const replay = await f.confirm(data);

    assert.equal(replay.active, false);
    assert.equal(replay.entitlements.canUseBenefits, false);
    assert.equal(f.s.payments.length, 1);
  }
});

test('100 mock occupied seats block checkout without labeling unpaid reservations sold', async () => {
  const f = fixture({ occupied: 100 });
  const availability = await f.founders.getFounderAvailability('FL');

  assert.equal(availability.availableSpots, 0);
  assert.equal(availability.soldOut, false);

  const res = await f.checkout();

  assert.equal(res.body.code, 'FOUNDER_STATE_FULL');
  assert.equal(f.s.creations, 0);

  const otherState = await f.founders.getFounderAvailability('GA');
  assert.equal(otherState.availableSpots, 100);
});

test('last mock seat is reserved once when two local module flows race', async () => {
  const f = fixture({ occupied: 99 });

  const responses = await Promise.all([
    f.checkout(),
    f.checkout(),
  ]);

  assert.ok(
    responses.every(r => r.statusCode === 200)
  );
  assert.equal(f.s.reservations.length, 100);
  assert.equal(f.s.reservations.at(-1).seat_number, 100);
  assert.equal(f.s.creations, 1);
});

test('100 mock paid seats report sold out independently of active membership counts', async () => {
  const f = fixture({
    occupied: 100,
    occupiedStatus: 'paid',
  });

  const a = await f.founders.getFounderAvailability('FL');

  assert.equal(a.paidFounders, 100);
  assert.equal(a.soldOut, true);
  assert.equal(a.canReserve, false);
});

test('founder state remains permanent and checkout enforces saved enrollment state', async () => {
  const f = fixture();
  await opened(f);

  await assert.rejects(
    f.founders.reserveFounderSpot({
      memberId: MEMBER,
      stateCode: 'GA',
      idempotencyKey: 'new-state-key',
    }),
    errorIs(409, 'FOUNDER_STATE_PERMANENT')
  );

  assert.equal(
    (await f.checkout({
      ...BODY,
      stateCode: 'GA',
    })).body.code,
    'FOUNDER_STATE_MISMATCH'
  );
});

test('elapsed reservation time alone never releases a seat or replaces a paid checkout', async () => {
  const f = fixture();
  const data = await opened(f);

  f.s.reservations[0].expires_at =
    new Date(NOW - 1000).toISOString();

  await assert.rejects(
    f.founders.releaseExpiredFounderReservation({
      memberId: MEMBER,
      reservationId: data.reservationId,
    }),
    errorIs(409, 'FOUNDER_RESERVATION_NOT_RELEASABLE')
  );

  assert.equal(
    rpcCalls(f, 'clr_expire_founder_reservation').length,
    0
  );
  assert.equal(
    f.s.reservations[0].status,
    'checkout_created'
  );
});

test('verified expired unpaid checkout releases via service and old request cannot silently restart', async () => {
  const f = fixture();
  const data = await opened(f);
  const session = f.s.sessions.get(data.checkoutSessionId);

  session.status = 'expired';
  session.payment_status = 'unpaid';
  session.expires_at = NOW / 1000 - 1;

  const res = await f.checkout();

  assert.equal(res.body.code, 'FOUNDER_CHECKOUT_EXPIRED');
  assert.equal(f.s.reservations[0].status, 'expired');

  assert.equal(
    (await f.checkout()).body.code,
    'FOUNDER_REQUEST_EXPIRED'
  );

  const fresh = await f.checkout({
    ...BODY,
    idempotencyKey: 'fresh-request-0002',
  });

  assert.equal(fresh.statusCode, 200);
  assert.notEqual(
    fresh.body.data.reservationId,
    data.reservationId
  );
});

test('disabled financial processing, existing subscription and untrusted origin prevent checkout creation', async () => {
  const disabled = fixture();
  disabled.s.config.financial_processing_enabled = false;

  assert.equal(
    (await disabled.checkout()).body.code,
    'FOUNDER_CHECKOUT_DISABLED'
  );
  assert.equal(disabled.s.creations, 0);

  const subscription = fixture();
  subscription.s.member.stripe_subscription_id = 'sub_regular';

  assert.equal(
    (await subscription.checkout()).body.code,
    'FOUNDER_UPGRADE_REVIEW_REQUIRED'
  );
  assert.equal(subscription.s.creations, 0);

  const origin = fixture();

  assert.equal(
    (await origin.checkout(BODY, {
      headers: {
        authorization: 'Bearer test-member-token',
        origin: 'https://evil.example',
      },
    })).statusCode,
    403
  );
  assert.equal(origin.s.creations, 0);
});

test('regular checkout marker prevents overlapping founder checkout while preserving the held reservation', async () => {
  const f = fixture();

  f.s.member.notes =
    'cardleo_regular_checkout_v1:' +
    JSON.stringify({
      regularCheckout: { id: 'existing' },
    });

  const res = await f.checkout();

  assert.equal(
    res.body.code,
    'REGULAR_CHECKOUT_REVIEW_REQUIRED'
  );
  assert.equal(f.s.creations, 0);
  assert.equal(f.s.reservations[0].status, 'held');
});

test('founder access does not itself claim payout qualification or waive its gates', async () => {
  const f = fixture();
  const { result } = await activated(f);

  assert.equal(
    result.entitlements.payoutMembershipEligible,
    true
  );

  assert.deepEqual(
    result.entitlements.payoutRequirements,
    {
      minimumHoldDays: 30,
      minimumQualifyingPersonalRecruits: 4,
      awardVerificationRequired: true,
      databasePayoutChecksRequired: true,
    }
  );

  assert.equal(
    Object.hasOwn(result, 'payoutApproved'),
    false
  );
});

test('public checkout and entitlement results do not expose password, client secret or API key', async () => {
  const f = fixture();
  const data = await opened(f);
  f.markPaid(data.checkoutSessionId);

  const result = await f.confirm(data);

  const authenticated = await f.members.getAuthenticatedMember({
    headers: {
      authorization: 'Bearer test-member-token',
    },
  });

  assert.doesNotMatch(
    JSON.stringify({ data, result, authenticated }),
    /PRIVATE_PASSWORD_HASH|PRIVATE_CLIENT_SECRET|sk_test_mock_only/
  );

  assert.equal(
    Object.isFrozen(result.entitlements),
    true
  );
  assert.equal(
    Object.isFrozen(authenticated.member),
    true
  );
});