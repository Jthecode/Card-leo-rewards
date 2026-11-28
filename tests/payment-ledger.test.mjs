/**
 * File 68 — tests/payment-ledger.test.mjs
 * Run: node --test tests/payment-ledger.test.mjs
 * Exercises the actual File 7 service with in-memory database/RPC and Stripe mocks.
 * No real SDK client, credentials, database, charge, transfer or refund is used.
 * Mock idempotency and RPC acceptance do NOT verify deployed SQL, constraints,
 * concurrent transactions, webhook signatures, provider delivery or settlement.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createPaymentLedger,
  PaymentLedgerError,
} from '../lib/payment-ledger.js';

const MEMBER = randomUUID();
const NOW = Date.parse('2026-11-22T20:00:00Z');
const meta = { signup_id: MEMBER, member_id: MEMBER };

function monthLine(
  start = '2026-11-10T14:00:00Z',
  id = 'il_month'
) {
  const date = new Date(start);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);

  return {
    id,
    amount: 2000,
    currency: 'usd',
    livemode: false,
    quantity: 1,
    proration: false,
    price: { id: 'price_month' },
    period: {
      start: date.getTime() / 1000,
      end: end.getTime() / 1000,
    },
  };
}

function fixture(options = {}) {
  const calls = [];
  const payments = new Map();
  const allocations = new Map();
  const pages = options.pages
    ? structuredClone(options.pages)
    : null;
  const total = options.total ?? 2000;

  const invoice = {
    id: 'in_paid',
    object: 'invoice',
    livemode: false,
    currency: 'usd',
    customer: 'cus_member',
    subscription: 'sub_member',
    metadata: { ...meta },
    status: 'paid',
    paid: true,
    amount_paid: total,
    amount_due: total,
    total,
    amount_remaining: 0,
    paid_out_of_band: false,
    pre_payment_credit_notes_amount: 0,
    post_payment_credit_notes_amount: 0,
    payment_intent: 'pi_paid',
    status_transitions: { paid_at: NOW / 1000 - 60 },
    ...options.invoice,
  };

  const charge = {
    id: 'ch_paid',
    object: 'charge',
    livemode: false,
    currency: 'usd',
    customer: 'cus_member',
    invoice: 'in_paid',
    payment_intent: 'pi_paid',
    amount: total,
    amount_captured: total,
    amount_refunded: 0,
    paid: true,
    captured: true,
    disputed: false,
    ...options.charge,
  };

  const intent = {
    id: 'pi_paid',
    object: 'payment_intent',
    livemode: false,
    currency: 'usd',
    customer: 'cus_member',
    status: 'succeeded',
    amount: total,
    amount_received: total,
    latest_charge: charge,
    client_secret: 'private-client-secret',
    ...options.intent,
  };

  const customer = {
    id: 'cus_member',
    livemode: false,
    metadata: { ...meta },
    ...options.customer,
  };

  const subscription = {
    id: 'sub_member',
    livemode: false,
    customer: 'cus_member',
    metadata: { ...meta },
    ...options.subscription,
  };

  const lines = options.lines || [monthLine()];

  const prices = {
    price_month: {
      id: 'price_month',
      currency: 'usd',
      livemode: false,
      billing_scheme: 'per_unit',
      unit_amount: 2000,
      type: 'recurring',
      recurring: { interval: 'month', interval_count: 1 },
      active: false,
    },
    price_enrollment: {
      id: 'price_enrollment',
      currency: 'usd',
      livemode: false,
      billing_scheme: 'per_unit',
      unit_amount: 2500,
      type: 'one_time',
      recurring: null,
      active: false,
    },
    ...options.prices,
  };

  const member = {
    id: MEMBER,
    stripe_customer_id: 'cus_member',
    password_hash: 'private-password-hash',
    ...options.member,
  };

  const session = {
    id: 'cs_paid',
    object: 'checkout.session',
    livemode: false,
    currency: 'usd',
    mode: 'subscription',
    client_reference_id: MEMBER,
    metadata: { ...meta },
    status: 'complete',
    payment_status: 'paid',
    invoice: 'in_paid',
    ...options.session,
  };

  const dispute = {
    id: 'dp_paid',
    object: 'dispute',
    amount: total,
    livemode: false,
    currency: 'usd',
    charge: 'ch_paid',
    payment_intent: 'pi_paid',
    status: 'under_review',
    ...options.dispute,
  };

  if (options.seedPayment) {
    payments.set(options.seedPayment.id, {
      ...options.seedPayment,
    });
    allocations.set(
      options.seedPayment.id,
      options.seedPeriods || []
    );
  }

  const client = {
    from(table) {
      if (![
        'clr_program_configuration',
        'signups',
        'clr_payments',
        'clr_monthly_allocations',
      ].includes(table)) {
        throw Error('Unexpected table');
      }

      const filters = {};
      calls.push(['from', table]);

      return {
        select() { return this; },
        eq(k, v) { filters[k] = v; return this; },
        maybeSingle() { return this; },

        async abortSignal() {
          if (options.neverTable === table) {
            return new Promise(() => {});
          }

          if (options.dbError === table) {
            return {
              data: null,
              error: { message: 'sensitive-database-error' },
            };
          }

          let data = null;

          if (table === 'clr_program_configuration') {
            data = {
              expected_stripe_livemode:
                Object.hasOwn(options, 'expectedMode')
                  ? options.expectedMode
                  : false,
            };
          }

          if (table === 'signups') {
            data = filters.id === member.id ? member : null;
          }

          if (table === 'clr_payments') {
            data = [...payments.values()].find(row =>
              Object.entries(filters).every(
                ([k, v]) => row[k] === v
              )
            ) || null;
          }

          if (table === 'clr_monthly_allocations') {
            data = (
              allocations.get(filters.payment_id) || []
            ).map(billing_period_start => ({
              billing_period_start,
            }));
          }

          return { data, error: null };
        },
      };
    },

    rpc(name, args) {
      calls.push(['rpc', name, args]);

      return {
        async abortSignal() {
          if (options.neverRpc === name) {
            return new Promise(() => {});
          }

          if (options.nullRpc === name) {
            return { data: null, error: null };
          }

          if (
            options.rpcError &&
            (!options.rpcErrorFor || options.rpcErrorFor === name)
          ) {
            return { data: null, error: options.rpcError };
          }

          if (name === 'clr_post_membership_payment') {
            let row = [...payments.values()].find(
              p => p.stripe_invoice_id === args.p_invoice_id
            );
            const duplicate = Boolean(row);

            if (!row) {
              row = {
                id: randomUUID(),
                signup_id: args.p_signup_id,
                payment_kind: args.p_payment_kind,
                currency: args.p_currency,
                livemode: args.p_livemode,
                expected_cents: args.p_collected_cents,
                collected_cents: args.p_collected_cents,
                refunded_cents: 0,
                status: 'paid',
                stripe_invoice_id: args.p_invoice_id,
                stripe_payment_intent_id: args.p_payment_intent_id,
                paid_at: args.p_paid_at,
              };

              payments.set(row.id, row);
              allocations.set(
                row.id,
                args.p_period_starts || []
              );
            }

            return {
              data: {
                payment: { ...row },
                duplicate,
                usable: row.status === 'paid',
              },
              error: null,
            };
          }

          if (name === 'clr_record_payment_reversal') {
            const row = payments.get(args.p_payment_id);

            if (args.p_kind === 'refund') {
              row.refunded_cents = args.p_total_refunded_cents;
              row.status =
                row.refunded_cents === row.collected_cents
                  ? 'refunded'
                  : 'partially_refunded';
            } else {
              row.status = 'disputed';
            }

            return {
              data: {
                payment: { ...row },
                requires_review: true,
              },
              error: null,
            };
          }

          throw Error('unexpected RPC');
        },
      };
    },
  };

  const stripe = {
    invoices: {
      async retrieve(id) {
        calls.push(['invoice', id]);

        if (options.stripeError) throw options.stripeError;
        if (options.never) return new Promise(() => {});

        return invoice;
      },
      async listLineItems(id, params) {
        calls.push(['lines', id, params]);
        return pages
          ? pages.shift()
          : { data: lines, has_more: false };
      },
    },
    customers: {
      async retrieve(id) {
        calls.push(['customer', id]);
        return customer;
      },
    },
    subscriptions: {
      async retrieve(id) {
        calls.push(['subscription', id]);
        return subscription;
      },
    },
    prices: {
      async retrieve(id) {
        calls.push(['price', id]);
        return prices[id];
      },
    },
    paymentIntents: {
      async retrieve(id) {
        calls.push(['intent', id]);
        return intent;
      },
    },
    charges: {
      async retrieve(id) {
        calls.push(['charge', id]);
        return charge;
      },
    },
    checkout: {
      sessions: {
        async retrieve(id) {
          calls.push(['session', id]);
          return session;
        },
      },
    },
    disputes: {
      async retrieve(id) {
        calls.push(['dispute', id]);
        return dispute;
      },
      async list() {
        calls.push(['dispute-list']);
        return options.disputeList || {
          data: [dispute],
          has_more: false,
        };
      },
    },
  };

  const api = createPaymentLedger({
    env: {
      STRIPE_SECRET_KEY: 'sk_test_fake',
      CARDLEO_ACTIVATION_PRICE_ID: 'price_enrollment',
      CARDLEO_MONTHLY_PRICE_ID: 'price_month',
      ...options.env,
    },
    getClient: async () => {
      calls.push(['init-db']);

      if (options.neverClient) {
        return new Promise(() => {});
      }

      return client;
    },
    getStripe: async () => {
      calls.push(['init-stripe']);

      if (options.neverStripe) {
        return new Promise(() => {});
      }

      return stripe;
    },
    now: () => Object.hasOwn(options, 'now') ? options.now : NOW,
    timeoutMs: options.timeoutMs ?? 100,
  });

  return {
    api,
    calls,
    payments,
    allocations,
    invoice,
    charge,
    prices,
    intent,
    session,
    dispute,
  };
}

const args = { memberId: MEMBER, invoiceId: 'in_paid' };

const statusIs = n => e =>
  e instanceof PaymentLedgerError && e.status === n;

const posted = f => f.calls.filter(
  c => c[0] === 'rpc' &&
    c[1] === 'clr_post_membership_payment'
);

const reversals = f => f.calls.filter(
  c => c[0] === 'rpc' &&
    c[1] === 'clr_record_payment_reversal'
);

async function rejectedWithoutPost(options, status = 409) {
  const f = fixture(options);
  await assert.rejects(
    f.api.recordPaidInvoice(args),
    statusIs(status)
  );
  assert.equal(posted(f).length, 0);
  return f;
}

test('a paid $20 invoice posts exactly one membership unit with provider amount and billing period', async () => {
  const { api, calls } = fixture();

  const result = await api.recordPaidInvoice({
    ...args,
    amount: 1,
    periods: ['1900-01-10'],
  });

  assert.equal(result.recorded, true);
  assert.equal(result.usable, true);
  assert.deepEqual(result.billingPeriodStarts, ['2026-11-10']);

  const post = calls.find(c => c[0] === 'rpc');

  assert.equal(post[1], 'clr_post_membership_payment');
  assert.equal(post[2].p_collected_cents, 2000);
  assert.equal(post[2].p_payment_kind, 'monthly');
  assert.ok(!JSON.stringify(result).includes('private-client-secret'));
});

test('$25 enrollment with a zero-dollar trial line posts no monthly reward units', async () => {
  const { api, calls } = fixture({
    total: 2500,
    lines: [
      {
        id: 'il_enroll',
        amount: 2500,
        currency: 'usd',
        livemode: false,
        quantity: 1,
        proration: false,
        price: { id: 'price_enrollment' },
      },
      { ...monthLine(), amount: 0 },
    ],
  });

  const result = await api.recordPaidInvoice(args);

  assert.equal(result.payment.paymentKind, 'enrollment');
  assert.deepEqual(result.billingPeriodStarts, []);
  assert.equal(
    calls.find(c => c[0] === 'rpc')[2].p_period_starts,
    null
  );
});

test('zero-dollar and unpaid invoices never post rewards', async () => {
  for (const options of [
    { total: 0 },
    { invoice: { status: 'open', paid: false } },
  ]) {
    const { api, calls } = fixture(options);
    const result = await api.recordPaidInvoice(args);

    assert.equal(result.recorded, false);
    assert.equal(result.usable, false);
    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('checkout and invoice delivery use the same invoice identity and do not create another payment', async () => {
  const { api, payments, calls } = fixture();

  const one = await api.recordPaidCheckoutSession({
    memberId: MEMBER,
    checkoutSessionId: 'cs_paid',
  });
  const two = await api.recordPaidInvoice(args);

  assert.equal(one.payment.id, two.payment.id);
  assert.equal(two.duplicate, true);
  assert.equal(payments.size, 1);

  assert.equal(
    calls.filter(c =>
      c[0] === 'rpc' &&
      c[1] === 'clr_post_membership_payment'
    ).length,
    1
  );
});

test('arrears require distinct original $20 monthly periods and reconcile to $40', async () => {
  const { api } = fixture({
    total: 4000,
    lines: [
      monthLine('2026-09-10T14:00:00Z', 'il_sep'),
      monthLine('2026-10-10T14:00:00Z', 'il_oct'),
    ],
  });

  const result = await api.recordPaidInvoice(args);

  assert.equal(result.payment.paymentKind, 'arrears');
  assert.deepEqual(
    result.billingPeriodStarts,
    ['2026-09-10', '2026-10-10']
  );
});

test('duplicate periods, wrong billing day, multi-month units and quantity multipliers are rejected', async () => {
  const wrongEnd = monthLine();
  wrongEnd.period.end += 86400;

  for (const options of [
    {
      total: 4000,
      lines: [
        monthLine(undefined, 'il_one'),
        monthLine(undefined, 'il_two'),
      ],
    },
    { lines: [monthLine('2026-11-11T14:00:00Z')] },
    { lines: [wrongEnd] },
    { lines: [{ ...monthLine(), quantity: 2 }] },
  ]) {
    const { api, calls } = fixture(options);

    await assert.rejects(
      api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('unrelated invoices are skipped, while mixed enrollment/monthly or unrelated products require review', async () => {
  const unrelated = fixture({
    lines: [{
      ...monthLine(),
      price: { id: 'price_shop' },
    }],
  });

  assert.equal(
    (await unrelated.api.recordPaidInvoice(args)).reason,
    'UNRELATED_INVOICE'
  );

  const enrollment = {
    id: 'il_enrollment',
    amount: 2500,
    currency: 'usd',
    livemode: false,
    quantity: 1,
    proration: false,
    price: { id: 'price_enrollment' },
  };

  for (const options of [
    {
      total: 4500,
      lines: [enrollment, monthLine()],
    },
    {
      total: 4000,
      lines: [
        monthLine(),
        {
          ...monthLine(undefined, 'il_shop'),
          price: { id: 'price_shop' },
        },
      ],
    },
  ]) {
    await assert.rejects(
      fixture(options).api.recordPaidInvoice(args),
      statusIs(409)
    );
  }
});

test('credits, out-of-band paid flags and unpaid balances cannot masquerade as new collection', async () => {
  for (const invoice of [
    { paid_out_of_band: true },
    { amount_remaining: 1 },
    { amount_due: 0 },
    { total: 1900 },
    { pre_payment_credit_notes_amount: 100 },
    { post_payment_credit_notes_amount: 100 },
  ]) {
    const { api, calls } = fixture({ invoice });

    await assert.rejects(
      api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('member ownership uses customer and subscription references, not email matching', async () => {
  for (const options of [
    { member: { stripe_customer_id: 'cus_other' } },
    { customer: { metadata: { signup_id: randomUUID() } } },
    { subscription: { metadata: { signup_id: randomUUID() } } },
    { invoice: { metadata: { signup_id: randomUUID() } } },
    {
      member: { stripe_customer_id: null },
      customer: { metadata: {} },
      invoice: { metadata: {} },
      subscription: { metadata: {} },
    },
  ]) {
    const { api, calls } = fixture(options);

    await assert.rejects(
      api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('payment amount received, capture, customer, mode and invoice linkage must all match', async () => {
  for (const options of [
    { intent: { amount_received: 0 } },
    { intent: { status: 'processing' } },
    { intent: { customer: 'cus_other' } },
    { charge: { captured: false } },
    { charge: { amount_captured: 1 } },
    { charge: { invoice: 'in_other' } },
    { charge: { payment_intent: 'pi_other' } },
    { charge: { livemode: true } },
  ]) {
    const { api, calls } = fixture(options);

    await assert.rejects(
      api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('price ID alone is insufficient: price currency, amount and recurrence are verified', async () => {
  const bad = {
    id: 'price_month',
    livemode: false,
    currency: 'usd',
    billing_scheme: 'per_unit',
    unit_amount: 2000,
    type: 'recurring',
    recurring: { interval: 'year', interval_count: 1 },
  };

  await assert.rejects(
    fixture({ prices: { price_month: bad } })
      .api.recordPaidInvoice(args),
    statusIs(409)
  );

  await assert.rejects(
    fixture({
      lines: [{ ...monthLine(), proration: true }],
    }).api.recordPaidInvoice(args),
    statusIs(409)
  );
});

test('mode and configuration errors stop verification without a financial write', async () => {
  for (const options of [
    { expectedMode: null },
    { expectedMode: true },
    { env: { STRIPE_SECRET_KEY: '' } },
    { env: { CARDLEO_MONTHLY_PRICE_ID: '' } },
  ]) {
    const { api, calls } = fixture(options);

    await assert.rejects(
      api.recordPaidInvoice(args),
      statusIs(503)
    );

    assert.ok(!calls.some(c => c[0] === 'rpc'));
  }
});

test('all invoice line pages are read and duplicate cursors/lines are rejected', async () => {
  const one = monthLine('2026-09-10T14:00:00Z', 'il_one');
  const two = monthLine('2026-10-10T14:00:00Z', 'il_two');

  const { api, calls } = fixture({
    total: 4000,
    pages: [
      { data: [one], has_more: true },
      { data: [two], has_more: false },
    ],
  });

  assert.equal(
    (await api.recordPaidInvoice(args)).payment.paymentKind,
    'arrears'
  );

  assert.equal(
    calls.filter(c => c[0] === 'lines')[1][2].starting_after,
    'il_one'
  );

  await assert.rejects(
    fixture({
      total: 4000,
      pages: [
        { data: [one], has_more: true },
        { data: [one], has_more: false },
      ],
    }).api.recordPaidInvoice(args),
    statusIs(409)
  );
});

test('modern line pricing representation is recognized while using verified configured price IDs', async () => {
  const line = monthLine();
  delete line.price;

  line.pricing = {
    price_details: { price: 'price_month' },
  };

  assert.equal(
    (await fixture({ lines: [line] })
      .api.recordPaidInvoice(args)).usable,
    true
  );
});

test('a refunded payment arriving before its paid webhook records gross history and then reversal without usable benefits', async () => {
  const { api, calls, payments } = fixture({
    charge: { amount_refunded: 2000 },
  });

  const result = await api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  assert.equal(result.usable, false);
  assert.equal(result.payment.status, 'refunded');
  assert.equal(payments.size, 1);

  assert.equal(
    calls.filter(c =>
      c[0] === 'rpc' &&
      c[1] === 'clr_post_membership_payment'
    ).length,
    1
  );

  assert.ok(calls.some(c =>
    c[0] === 'rpc' &&
    c[1] === 'clr_record_payment_reversal' &&
    c[2].p_idempotency_key ===
      'stripe:refund-total:ch_paid:2000'
  ));
});

test('paid webhook replay cannot restore a refunded payment or award a second payment', async () => {
  const { api, charge, payments } = fixture();

  await api.recordPaidInvoice(args);
  charge.amount_refunded = 1000;

  await api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  const replay = await api.recordPaidInvoice(args);

  assert.equal(replay.usable, false);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.payment.status, 'partially_refunded');
  assert.equal(payments.size, 1);
});

test('disputes synchronize a conservative hold and closed/won events do not automatically restore paid status', async () => {
  const { api } = fixture({
    charge: { disputed: true },
  });

  const result = await api.recordDispute({
    memberId: MEMBER,
    disputeId: 'dp_paid',
  });

  assert.equal(result.payment.status, 'disputed');
  assert.equal(result.usable, false);
  assert.equal(result.requiresReview, true);

  const closed = fixture({
    charge: { disputed: true },
    dispute: { status: 'won' },
  });

  const review = await closed.api.recordDispute({
    memberId: MEMBER,
    disputeId: 'dp_paid',
  });

  assert.equal(review.requiresReview, true);
  assert.equal(review.usable, false);
});

test('pending checkout and founder checkout cannot be credited as regular membership', async () => {
  const pending = fixture({
    session: { status: 'open', payment_status: 'unpaid' },
  });

  assert.equal(
    (await pending.api.recordPaidCheckoutSession({
      memberId: MEMBER,
      checkoutSessionId: 'cs_paid',
    })).recorded,
    false
  );

  const founder = fixture({
    session: {
      mode: 'payment',
      metadata: {
        ...meta,
        cardleo_membership_type: 'founder',
      },
    },
  });

  await assert.rejects(
    founder.api.recordPaidCheckoutSession({
      memberId: MEMBER,
      checkoutSessionId: 'cs_paid',
    }),
    statusIs(409)
  );
});

test('database errors, disabled RPCs, Stripe errors and timeouts do not leak secrets', async () => {
  for (const [options, status] of [
    [{ dbError: 'signups' }, 503],
    [{
      rpcError: {
        message: 'CLR_PROCESSING_DISABLED',
        code: 'P0001',
      },
    }, 503],
    [{ stripeError: Error('private-service-key') }, 503],
    [{ never: true, timeoutMs: 10 }, 503],
  ]) {
    await assert.rejects(
      fixture(options).api.recordPaidInvoice(args),
      e => e.status === status &&
        !e.message.includes('private-service-key')
    );
  }
});

test('invalid identifiers fail before initialization; ledger lookup cannot read another member payment', async () => {
  const x = fixture();

  await assert.rejects(
    x.api.recordPaidInvoice({
      memberId: 'bad',
      invoiceId: 'in_paid',
    }),
    statusIs(400)
  );

  assert.equal(x.calls.length, 0);

  const seeded = {
    id: randomUUID(),
    signup_id: randomUUID(),
    stripe_invoice_id: 'in_paid',
    status: 'paid',
  };

  await assert.rejects(
    fixture({ seedPayment: seeded })
      .api.getPaymentLedgerEntry({
        memberId: MEMBER,
        paymentId: seeded.id,
      }),
    statusIs(409)
  );
});

test('partial disputes are never journaled as full-payment reversals', async () => {
  const { api, calls } = fixture({
    charge: { disputed: true },
    dispute: { amount: 500 },
  });

  await assert.rejects(
    api.recordDispute({
      memberId: MEMBER,
      disputeId: 'dp_paid',
    }),
    statusIs(409)
  );

  assert.ok(!calls.some(c =>
    c[0] === 'rpc' &&
    c[1] === 'clr_record_payment_reversal'
  ));
});

test('invoice-first and checkout-first delivery share one canonical payment in the mock', async () => {
  const f = fixture();
  const invoice = await f.api.recordPaidInvoice(args);

  const checkout = await f.api.recordPaidCheckoutSession({
    memberId: MEMBER,
    checkoutSessionId: 'cs_paid',
  });

  assert.equal(checkout.payment.id, invoice.payment.id);
  assert.equal(checkout.duplicate, true);
  assert.equal(f.payments.size, 1);
  assert.equal(posted(f).length, 1);
});

test('mock concurrent delivery sends one canonical invoice identity to the RPC', async () => {
  const f = fixture();

  const results = await Promise.all([
    f.api.recordPaidInvoice(args),
    f.api.recordPaidInvoice(args),
  ]);

  assert.equal(
    new Set(results.map(r => r.payment.id)).size,
    1
  );
  assert.equal(f.payments.size, 1);

  assert.ok(posted(f).every(c =>
    c[2].p_invoice_id === 'in_paid' &&
    c[2].p_payment_intent_id === 'pi_paid'
  ));
});

test('monthly RPC receives only verified accounting fields, not caller reward instructions', async () => {
  const f = fixture();

  await f.api.recordPaidInvoice({
    ...args,
    amount: 100000,
    memberState: 'GA',
    directSponsorId: 'forged',
    bonusCents: 10000,
  });

  assert.deepEqual(posted(f)[0][2], {
    p_signup_id: MEMBER,
    p_payment_kind: 'monthly',
    p_collected_cents: 2000,
    p_currency: 'usd',
    p_livemode: false,
    p_invoice_id: 'in_paid',
    p_payment_intent_id: 'pi_paid',
    p_checkout_session_id: null,
    p_paid_at: new Date(NOW - 60000).toISOString(),
    p_period_starts: ['2026-11-10'],
  });

  assert.ok(
    f.calls
      .filter(c => c[0] === 'rpc')
      .every(c => c[1] === 'clr_post_membership_payment')
  );
});

test('replayed invoice cannot change its recorded amount, member, intent or billing periods', async () => {
  for (const change of [
    f => {
      [...f.payments.values()][0].collected_cents = 1999;
    },
    f => {
      [...f.payments.values()][0].signup_id = randomUUID();
    },
    f => {
      [...f.payments.values()][0].stripe_payment_intent_id =
        'pi_other';
    },
    f => {
      f.allocations.set(
        [...f.payments.keys()][0],
        ['2026-10-10']
      );
    },
  ]) {
    const f = fixture();

    await f.api.recordPaidInvoice(args);
    change(f);

    await assert.rejects(
      f.api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.equal(posted(f).length, 1);
  }
});

test('expanded provider references and modern invoice parent subscription are accepted', async () => {
  const f = fixture({
    invoice: {
      customer: { id: 'cus_member' },
      subscription: null,
      parent: {
        subscription_details: {
          subscription: 'sub_member',
          metadata: { ...meta },
        },
      },
      payment_intent: { id: 'pi_paid' },
    },
    intent: {
      customer: { id: 'cus_member' },
      latest_charge: 'ch_paid',
    },
    charge: {
      customer: { id: 'cus_member' },
      invoice: { id: 'in_paid' },
      payment_intent: { id: 'pi_paid' },
    },
  });

  assert.equal(
    (await f.api.recordPaidInvoice(args)).usable,
    true
  );

  assert.ok(f.calls.some(c => c[0] === 'charge'));
});

test('deleted customers, foreign subscriptions and missing invoice identity require review', async () => {
  for (const options of [
    { customer: { deleted: true } },
    { subscription: { customer: 'cus_other' } },
    { subscription: { id: 'sub_other' } },
    {
      invoice: { metadata: {} },
      subscription: { metadata: {} },
    },
  ]) {
    await rejectedWithoutPost(options);
  }
});

test('provider resource identities, currency and mode cannot be substituted', async () => {
  for (const options of [
    { invoice: { id: 'in_other' } },
    { invoice: { object: 'charge' } },
    { invoice: { livemode: true } },
    { invoice: { currency: 'cad' } },
    { intent: { id: 'pi_other' } },
    { intent: { object: 'charge' } },
    { intent: { currency: 'cad' } },
    { charge: { currency: 'cad' } },
    { charge: { paid: false } },
    { charge: { disputed: 'false' } },
    { charge: { amount_refunded: -1 } },
    { charge: { amount_refunded: 2001 } },
  ]) {
    await rejectedWithoutPost(options);
  }
});

test('paid-at timestamps must be valid and no more than five minutes ahead', async () => {
  for (const paid_at of [
    0, -1, 1.5, NaN, NOW / 1000 + 301,
  ]) {
    await rejectedWithoutPost({
      invoice: { status_transitions: { paid_at } },
    });
  }

  assert.equal(
    (await fixture({
      invoice: {
        status_transitions: {
          paid_at: NOW / 1000 + 300,
        },
      },
    }).api.recordPaidInvoice(args)).usable,
    true
  );

  await rejectedWithoutPost({ now: NaN }, 503);
});

test('line amounts, currency, mode and nested prorations are verified before posting', async () => {
  for (const patch of [
    { amount: -1 },
    { amount: 1999 },
    { amount: 2000.5 },
    { currency: 'cad' },
    { livemode: true },
    {
      parent: {
        subscription_item_details: { proration: true },
      },
    },
    {
      parent: {
        invoice_item_details: { proration: true },
      },
    },
  ]) {
    await rejectedWithoutPost({
      lines: [{ ...monthLine(), ...patch }],
    });
  }
});

test('historical inactive prices are accepted only when their financial attributes still match', async () => {
  const f = fixture();

  assert.equal(f.prices.price_month.active, false);
  assert.equal(
    (await f.api.recordPaidInvoice(args)).usable,
    true
  );

  for (const patch of [
    { id: 'price_other' },
    { currency: 'cad' },
    { livemode: true },
    { unit_amount: 1999 },
    { billing_scheme: 'tiered' },
    { type: 'one_time' },
    { recurring: { interval: 'month', interval_count: 2 } },
  ]) {
    const base = fixture().prices.price_month;

    await rejectedWithoutPost({
      prices: { price_month: { ...base, ...patch } },
    });
  }
});

test('line pagination rejects malformed, empty continuation and oversized page sequences', async () => {
  for (const pages of [
    [{ data: [], has_more: true }],
    [{ data: null, has_more: false }],
    [{ data: [], has_more: 'false' }],
    Array.from({ length: 10 }, (_, i) => ({
      data: [{ ...monthLine(), id: `il_page${i}` }],
      has_more: true,
    })),
  ]) {
    await rejectedWithoutPost({ pages });
  }
});

test('a no-refund provider result is skipped without a reversal write', async () => {
  const f = fixture();

  await f.api.recordPaidInvoice(args);

  const r = await f.api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'NO_CONFIRMED_REFUND');
  assert.equal(reversals(f).length, 0);
});

test('refund retries use the same cumulative key and a later larger refund has a new key', async () => {
  const f = fixture();

  await f.api.recordPaidInvoice(args);
  f.charge.amount_refunded = 1000;

  await f.api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  await f.api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  f.charge.amount_refunded = 2000;

  const full = await f.api.recordChargeRefund({
    memberId: MEMBER,
    chargeId: 'ch_paid',
  });

  assert.deepEqual(
    reversals(f).map(c => c[2].p_idempotency_key),
    [
      'stripe:refund-total:ch_paid:1000',
      'stripe:refund-total:ch_paid:1000',
      'stripe:refund-total:ch_paid:2000',
    ]
  );

  assert.equal(full.payment.refundedCents, 2000);
  assert.equal(full.usable, false);
  assert.equal(posted(f).length, 1);
});

test('failed reversal sync never returns a usable payment or hides the required retry', async () => {
  const f = fixture({
    charge: { amount_refunded: 1000 },
    rpcErrorFor: 'clr_record_payment_reversal',
    rpcError: { message: 'private-rpc-error' },
  });

  await assert.rejects(
    f.api.recordPaidInvoice(args),
    e => statusIs(503)(e) &&
      !e.message.includes('private-rpc-error')
  );

  assert.equal(posted(f).length, 1);
  assert.equal(reversals(f).length, 1);
});

test('closed or won disputes remain manual review with no automatic restoration', async () => {
  for (const status of ['won', 'warning_closed']) {
    const f = fixture({ dispute: { status } });

    await f.api.recordPaidInvoice(args);

    const r = await f.api.recordDispute({
      memberId: MEMBER,
      disputeId: 'dp_paid',
    });

    assert.equal(r.recorded, false);
    assert.equal(r.usable, false);
    assert.equal(r.requiresReview, true);
    assert.equal(r.reason, 'DISPUTE_STATUS_REQUIRES_REVIEW');
    assert.equal(reversals(f).length, 0);
  }
});

test('ambiguous dispute listing cannot authorize an automatic full-payment reversal', async () => {
  for (const disputeList of [
    { data: [], has_more: true },
    { data: null, has_more: false },
  ]) {
    const f = fixture({
      charge: { disputed: true },
      disputeList,
    });

    await assert.rejects(
      f.api.recordPaidInvoice(args),
      statusIs(409)
    );

    assert.equal(reversals(f).length, 0);
  }

  const f = fixture({
    charge: { disputed: true },
    dispute: { charge: 'ch_other' },
  });

  await assert.rejects(
    f.api.recordDispute({
      memberId: MEMBER,
      disputeId: 'dp_paid',
    }),
    statusIs(409)
  );

  assert.equal(reversals(f).length, 0);
});

test('checkout verifies member, currency, mode, metadata and invoice presence', async () => {
  for (const session of [
    { client_reference_id: randomUUID() },
    { currency: 'cad' },
    { livemode: true },
    { metadata: {} },
    { mode: 'payment' },
    { id: 'cs_other' },
    { invoice: null },
  ]) {
    const f = fixture({ session });

    await assert.rejects(
      f.api.recordPaidCheckoutSession({
        memberId: MEMBER,
        checkoutSessionId: 'cs_paid',
      }),
      e => e instanceof PaymentLedgerError &&
        [400, 409].includes(e.status)
    );

    assert.equal(posted(f).length, 0);
  }
});

test('database and provider initialization, reads and RPC calls have bounded timeouts', async () => {
  for (const options of [
    { neverClient: true },
    { neverStripe: true },
    { neverTable: 'clr_program_configuration' },
    { neverTable: 'signups' },
    { neverRpc: 'clr_post_membership_payment' },
  ]) {
    const f = fixture({ ...options, timeoutMs: 5 });

    await assert.rejects(
      f.api.recordPaidInvoice(args),
      statusIs(503)
    );
  }
});

test('known SQL guards map to safe errors without retrying a failed write', async () => {
  for (const [rpcError, status] of [
    [{
      message: 'CLR_PROCESSING_DISABLED',
      code: 'P0001',
    }, 503],
    [{
      message: 'CLR_STRIPE_MODE_NOT_CONFIGURED_OR_MISMATCHED',
      code: 'P0001',
    }, 503],
    [{
      message: 'CLR_LIFETIME_FOUNDER_MUST_NOT_BE_CHARGED_REGULAR_FEES',
      code: 'P0001',
    }, 409],
    [{
      message: 'private-unique-detail',
      code: '23505',
    }, 409],
    [{
      message: 'CLR_REVIEW_REQUIRED',
      code: 'P0001',
    }, 409],
    [{
      message: 'private-db-detail',
      code: 'XX000',
    }, 503],
  ]) {
    const f = fixture({ rpcError });

    await assert.rejects(
      f.api.recordPaidInvoice(args),
      e => statusIs(status)(e) &&
        !e.message.includes('private-')
    );

    assert.equal(posted(f).length, 1);
    assert.equal(f.payments.size, 0);
  }

  await assert.rejects(
    fixture({
      nullRpc: 'clr_post_membership_payment',
    }).api.recordPaidInvoice(args),
    statusIs(503)
  );
});

test('missing provider resources return safe not-found errors', async () => {
  const f = fixture({
    stripeError: {
      code: 'resource_missing',
      message: 'private-provider-response',
    },
  });

  await assert.rejects(
    f.api.recordPaidInvoice(args),
    e => statusIs(404)(e) &&
      e.code === 'STRIPE_PAYMENT_NOT_FOUND' &&
      !e.message.includes('private-')
  );

  assert.equal(posted(f).length, 0);
});

test('invalid IDs for all entry points fail before any service is initialized', async () => {
  const operations = [
    api => api.recordPaidInvoice({
      memberId: MEMBER,
      invoiceId: 'cs_wrong',
    }),
    api => api.recordPaidCheckoutSession({
      memberId: MEMBER,
      checkoutSessionId: 'bad',
    }),
    api => api.recordChargeRefund({
      memberId: MEMBER,
      chargeId: 'https://example.test',
    }),
    api => api.recordDispute({
      memberId: MEMBER,
      disputeId: 'dp_bad value',
    }),
    api => api.getPaymentLedgerEntry({
      memberId: MEMBER,
      paymentId: 'bad',
    }),
  ];

  for (const operation of operations) {
    const f = fixture();

    await assert.rejects(
      operation(f.api),
      statusIs(400)
    );

    assert.equal(f.calls.length, 0);
  }
});

test('ledger lookup is read-only, owner-scoped and returns a frozen sanitized DTO', async () => {
  const f = fixture();
  const paid = await f.api.recordPaidInvoice(args);
  f.calls.length = 0;

  const r = await f.api.getPaymentLedgerEntry({
    memberId: MEMBER,
    paymentId: paid.payment.id,
  });

  assert.equal(r.id, paid.payment.id);
  assert.equal(r.memberId, MEMBER);
  assert.equal(Object.isFrozen(r), true);

  assert.equal(
    f.calls.some(c =>
      c[0] === 'rpc' || c[0] === 'init-stripe'
    ),
    false
  );

  assert.equal(
    await f.api.getPaymentLedgerEntry({
      memberId: MEMBER,
      paymentId: randomUUID(),
    }),
    null
  );

  assert.doesNotMatch(
    JSON.stringify(r),
    /password_hash|client_secret|private-/
  );

  assert.equal(Object.isFrozen(paid), true);
  assert.equal(Object.isFrozen(paid.billingPeriodStarts), true);
});

test('missing member returns not-found rather than posting or inventing an account', async () => {
  await rejectedWithoutPost({
    member: { id: randomUUID() },
  }, 404);
});

test('invalid timeout configuration is rejected before running the ledger', () => {
  for (const timeoutMs of [
    0, -1, 30001, 0.5, '100', null, NaN,
  ]) {
    assert.throws(
      () => createPaymentLedger({ timeoutMs }),
      TypeError
    );
  }
});