/**
 * File 70 — tests/financial-sandbox.test.mjs
 * Run: node --test tests/financial-sandbox.test.mjs
 * Tests File 59's isolated model with explicit test-only policy assumptions.
 * No database, provider clients, credentials, payments or transfers are used.
 * Model outcomes do not approve live policy or verify financial integration.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createFinancialSandbox,
  runFinancialSandbox,
  FinancialSandboxError,
} from '../lib/financial-sandbox.js';

const policy = {
  qualification: 'first_monthly_payment',
  holdStart: 'award_created_at',
  poolSplit: 'equal_all_eligible_founders',
  poolAnchor: '2026-01-01T00:00:00.000Z',
};

const startAt = '2026-01-10T00:00:00.000Z';

const create = (overrides = {}) =>
  createFinancialSandbox({
    startAt,
    policy,
    ...overrides,
  });

function register(
  s,
  id,
  kind = 'regular',
  referrerId = null,
  state = 'FL'
) {
  return s.registerMember({
    memberId: 'sim_' + id,
    membershipType: kind,
    state,
    referrerId: referrerId ? 'sim_' + referrerId : null,
  });
}

function payment(
  s,
  id,
  kind,
  amountCents,
  periods = [],
  suffix = ''
) {
  return s.recordPayment({
    paymentId: `sim_${id}_${kind}${suffix}`,
    memberId: 'sim_' + id,
    kind,
    amountCents,
    currency: 'usd',
    periods,
  });
}

function activate(
  s,
  id,
  kind = 'regular',
  referrerId = null,
  state = 'FL'
) {
  register(s, id, kind, referrerId, state);

  if (kind === 'founder') {
    payment(s, id, 'founder', 100000);
  } else {
    payment(s, id, 'enrollment', 2500);
    payment(s, id, 'monthly', 2000, ['2026-01']);
  }
}

const errorCode = (fn, code) =>
  assert.throws(
    fn,
    e => e instanceof FinancialSandboxError && e.code === code
  );

test('pure model imports only program rules and never reads credentials or providers', () => {
  const s = readFileSync(
    new URL('../lib/financial-sandbox.js', import.meta.url),
    'utf8'
  );

  assert.doesNotMatch(
    s,
    /\bfetch\s*\(|process\.env|supabaseAdmin|from ["']stripe|from ["']\.\/lithic/
  );

  assert.match(s, /from "\.\/program-rules.js"/);
});

test('empty run is NOT_RUN and never production verified', () => {
  const r = runFinancialSandbox();

  assert.equal(r.status, 'NOT_RUN');
  assert.equal(r.productionVerified, false);
  assert.equal(r.providerVerified, false);
  assert.equal(r.databaseVerified, false);
  assert.ok(r.snapshot.limitations.length >= 5);
});

test('regular 25 enrollment does not create commissions or pool contributions', () => {
  const s = create();

  register(s, 'a');
  payment(s, 'a', 'enrollment', 2500);

  const r = s.getSnapshot();

  assert.equal(r.totals.enrollmentCollectedCents, 2500);
  assert.equal(r.totals.poolContributedCents, 0);
  assert.equal(r.awards.length, 0);
  assert.equal(s.getMember('sim_a').benefitsActive, false);
});

test('20 splits 7 direct 1 second 2 pool 10 company using paid founder sponsors', () => {
  const s = create();

  activate(s, 'root', 'founder');
  activate(s, 'direct', 'founder', 'root');
  activate(s, 'payer', 'regular', 'direct');

  const r = s.getSnapshot();

  assert.equal(r.totals.monthlyCollectedCents, 2000);
  assert.equal(r.totals.companyAllocatedCents, 1000);
  assert.equal(r.totals.poolContributedCents, 200);
  assert.equal(r.totals.unallocatedReferralCents, 0);

  assert.equal(
    r.awards.find(a => a.kind === 'direct').amountCents,
    700
  );
  assert.equal(
    r.awards.find(a => a.kind === 'second_level').amountCents,
    100
  );
  assert.equal(
    r.awards.find(a => a.kind === 'second_level').memberId,
    'sim_root'
  );
  assert.equal(
    s.getMember('sim_direct').charges.monthlyChargeCents,
    0
  );
});

test('missing sponsors leave 8 unallocated without increasing company or pool', () => {
  const s = create();
  activate(s, 'a');

  const r = s.getSnapshot();

  assert.equal(r.totals.unallocatedReferralCents, 800);
  assert.equal(r.totals.companyAllocatedCents, 1000);
  assert.equal(r.totals.poolContributedCents, 200);
});

test('founder 1000 replaces regular charges and creates no founder-purchase commissions', () => {
  const s = create();
  activate(s, 'f', 'founder');

  assert.equal(s.getMember('sim_f').benefitsActive, true);
  assert.equal(
    s.getMember('sim_f').charges.initialChargeCents,
    100000
  );
  assert.equal(
    s.getMember('sim_f').charges.monthlyChargeCents,
    0
  );
  assert.equal(s.getSnapshot().awards.length, 0);

  errorCode(
    () => payment(s, 'f', 'monthly', 2000, ['2026-01']),
    'INVALID_MONTHLY_PAYMENT'
  );

  errorCode(
    () => payment(s, 'f', 'enrollment', 2500),
    'INVALID_ENROLLMENT_PAYMENT'
  );
});

test('founder state cap includes unpaid reservations, state remains immutable and states are independent', () => {
  const s = create();

  for (let i = 0; i < 100; i++) {
    register(s, 'f' + i, 'founder');
  }

  errorCode(
    () => register(s, 'overflow', 'founder'),
    'FOUNDER_STATE_FULL'
  );

  register(s, 'other', 'founder', null, 'GA');

  errorCode(
    () => register(s, 'f0', 'founder', null, 'GA'),
    'IMMUTABLE_MEMBER_CONFLICT'
  );

  assert.equal(
    s.getSnapshot().founderCapacity.find(x => x.state === 'FL')
      .available,
    0
  );

  assert.equal(
    s.getSnapshot().founderCapacity.find(x => x.state === 'GA')
      .occupied,
    1
  );
});

test('member replay cannot reparent or change membership type', () => {
  const s = create();

  register(s, 'a');
  register(s, 'b');

  assert.equal(register(s, 'a').duplicate, true);

  errorCode(
    () => register(s, 'a', 'regular', 'b'),
    'IMMUTABLE_MEMBER_CONFLICT'
  );

  errorCode(
    () => register(s, 'a', 'founder'),
    'IMMUTABLE_MEMBER_CONFLICT'
  );
});

test('failed payments preserve both levels and a 2-month reactivation costs 40 only', () => {
  const s = create();

  activate(s, 'parent', 'founder');
  activate(s, 'a', 'regular', 'parent');
  activate(s, 'child', 'regular', 'a');

  s.advanceTo({ at: '2026-03-10T00:00:00.000Z' });
  s.recordFailedMonthly({
    memberId: 'sim_a',
    period: '2026-02',
  });
  s.recordFailedMonthly({
    memberId: 'sim_a',
    period: '2026-03',
  });

  assert.equal(s.getMember('sim_a').benefitsActive, false);
  assert.equal(s.getMember('sim_a').arrearsCents, 4000);

  errorCode(
    () => payment(s, 'a', 'arrears', 2000, ['2026-02']),
    'ARREARS_MISMATCH'
  );

  payment(s, 'a', 'arrears', 4000, ['2026-02', '2026-03']);

  assert.equal(s.getMember('sim_a').benefitsActive, true);
  assert.equal(s.getMember('sim_child').referrerId, 'sim_a');
  assert.equal(
    s.getSnapshot().totals.enrollmentCollectedCents,
    5000
  );
});

test('founders have no monthly failure or arrears', () => {
  const s = create();
  activate(s, 'f', 'founder');

  errorCode(
    () => s.recordFailedMonthly({
      memberId: 'sim_f',
      period: '2026-01',
    }),
    'FOUNDER_MONTHLY_EXEMPT'
  );

  assert.equal(s.getMember('sim_f').arrearsCents, 0);
});

test('failed period can be recorded after 10th but not before', () => {
  const s = create({
    startAt: '2026-01-01T00:00:00.000Z',
  });

  register(s, 'a');

  errorCode(
    () => s.recordFailedMonthly({
      memberId: 'sim_a',
      period: '2026-01',
    }),
    'PERIOD_NOT_ENDED'
  );

  s.advanceTo({ at: startAt });

  s.recordFailedMonthly({
    memberId: 'sim_a',
    period: '2026-01',
  });

  assert.equal(s.getMember('sim_a').arrearsCents, 2000);
});

test('renewals create commission and pool contributions but never additional recruits', () => {
  const s = create();

  activate(s, 'f', 'founder');
  activate(s, 'a', 'regular', 'f');

  s.advanceTo({ at: '2026-02-10T00:00:00.000Z' });

  payment(s, 'a', 'monthly', 2000, ['2026-02'], '2');

  assert.equal(
    s.getMember('sim_f').qualifyingPersonalRecruits,
    1
  );
  assert.equal(s.getSnapshot().totals.poolContributedCents, 400);
  assert.equal(
    s.getSnapshot().awards.filter(a => a.kind === 'direct').length,
    2
  );
});

test('10 and 20 distinct recruits create exactly two 100 bonuses for a founder', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 1; i <= 20; i++) {
    activate(s, 'r' + i, 'regular', 'f');

    if (i === 9) {
      assert.equal(
        s.getSnapshot().awards.filter(a => a.kind === 'bonus').length,
        0
      );
    }

    if (i === 10) {
      assert.equal(
        s.getSnapshot().awards.filter(a => a.kind === 'bonus').length,
        1
      );
    }
  }

  const bonuses = s.getSnapshot().awards.filter(
    a => a.kind === 'bonus'
  );

  assert.equal(bonuses.length, 2);
  assert.equal(
    bonuses.reduce((a, b) => a + b.amountCents, 0),
    20000
  );
  assert.equal(
    s.getMember('sim_f').charges.monthlyChargeCents,
    0
  );
});

test('founder recruits count only with an explicit founder qualification assumption', () => {
  for (const [qualification, want] of [
    ['first_monthly_payment', 0],
    ['monthly_or_paid_founder', 1],
  ]) {
    const s = create({
      policy: { ...policy, qualification },
    });

    activate(s, 'f', 'founder');
    activate(s, 'child', 'founder', 'f');

    assert.equal(
      s.getMember('sim_f').qualifyingPersonalRecruits,
      want
    );
    assert.equal(s.getSnapshot().totals.poolContributedCents, 0);
  }
});

test('exact payment replay is idempotent and changed data is rejected', () => {
  const s = create();
  activate(s, 'a');

  assert.equal(
    payment(s, 'a', 'monthly', 2000, ['2026-01']).duplicate,
    true
  );

  errorCode(
    () => payment(s, 'a', 'monthly', 4000, ['2026-01']),
    'PAYMENT_REPLAY_CONFLICT'
  );

  assert.equal(s.getSnapshot().totals.poolContributedCents, 200);
});

test('different payment ID cannot pay the same period twice', () => {
  const s = create();
  activate(s, 'a');

  errorCode(
    () => payment(s, 'a', 'monthly', 2000, ['2026-01'], 'again'),
    'PERIOD_ALREADY_PAID'
  );

  assert.equal(
    s.getSnapshot().totals.monthlyCollectedCents,
    2000
  );
});

test('multi-period failure rolls back all earlier changes in the operation', () => {
  const s = create();
  activate(s, 'a');

  s.advanceTo({ at: '2026-03-10T00:00:00.000Z' });
  payment(s, 'a', 'monthly', 2000, ['2026-03'], 'march');

  s.recordFailedMonthly({
    memberId: 'sim_a',
    period: '2026-02',
  });

  const before = s.getSnapshot();

  errorCode(
    () => payment(
      s,
      'a',
      'monthly',
      4000,
      ['2026-02', '2026-03'],
      'bad'
    ),
    'INVALID_MONTHLY_PAYMENT'
  );

  assert.deepEqual(s.getSnapshot(), before);
});

test('unresolved policy creates no invented qualification or payout approval', () => {
  const s = create({ policy: {} });

  activate(s, 'f', 'founder');
  activate(s, 'a', 'regular', 'f');

  const r = s.getSnapshot();

  assert.equal(
    r.members.find(m => m.id === 'sim_f')
      .qualifyingPersonalRecruits,
    null
  );

  assert.ok(
    r.awards[0].eligibility.blockers.includes(
      'QUALIFICATION_POLICY_UNRESOLVED'
    )
  );

  assert.ok(
    r.awards[0].eligibility.blockers.includes(
      'HOLD_START_POLICY_UNRESOLVED'
    )
  );

  assert.equal(r.productionVerified, false);
});

test('30 days and four qualifying personal recruits gate payouts, retries never double pay', () => {
  const s = create();

  activate(s, 'f', 'founder');
  activate(s, 'r0', 'regular', 'f');

  const award = s.getSnapshot().awards[0];

  errorCode(
    () => s.simulatePayout({
      requestId: 'sim_payout',
      awardId: award.id,
    }),
    'MODEL_PAYOUT_BLOCKED'
  );

  for (let i = 1; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-02-08T23:59:59.999Z' });

  assert.equal(
    s.payoutEligibility({ awardId: award.id }).eligible,
    false
  );

  s.advanceTo({ at: '2026-02-09T00:00:00.000Z' });

  assert.equal(
    s.payoutEligibility({ awardId: award.id }).eligible,
    true
  );

  const paid = s.simulatePayout({
    requestId: 'sim_payout',
    awardId: award.id,
  });

  assert.equal(paid.providerVerified, false);
  assert.equal(paid.amountCents, 700);

  assert.equal(
    s.simulatePayout({
      requestId: 'sim_payout',
      awardId: award.id,
    }).duplicate,
    true
  );

  errorCode(
    () => s.simulatePayout({
      requestId: 'sim_other',
      awardId: award.id,
    }),
    'MODEL_PAYOUT_BLOCKED'
  );

  assert.equal(s.getSnapshot().totals.simulatedPaidCents, 700);
});

test('one pool spans states and closes only completed anchored three-month periods', () => {
  const s = create();

  activate(s, 'fl', 'founder', null, 'FL');
  activate(s, 'ga', 'founder', null, 'GA');

  for (const f of ['fl', 'ga']) {
    for (let i = 0; i < 4; i++) {
      activate(s, f + i, 'regular', f);
    }
  }

  const input = {
    distributionId: 'sim_quarter',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-04-01T00:00:00.000Z',
  };

  errorCode(
    () => s.simulatePoolDistribution(input),
    'INVALID_POOL_PERIOD'
  );

  s.advanceTo({ at: input.periodEnd });

  const result = s.simulatePoolDistribution(input);

  assert.equal(result.recipients, 2);
  assert.equal(result.contributedCents, 1600);
  assert.equal(result.shareCents, 800);
  assert.equal(s.getSnapshot().totals.poolAwardedCents, 1600);
  assert.equal(s.simulatePoolDistribution(input).duplicate, true);

  errorCode(
    () => s.simulatePoolDistribution({
      ...input,
      distributionId: 'sim_again',
    }),
    'POOL_PERIOD_ALREADY_ALLOCATED'
  );

  assert.equal(
    s.getSnapshot().awards.filter(
      a => a.kind === 'founder_pool'
    ).length,
    2
  );

  assert.equal(
    result.policyAssumption,
    'equal_all_eligible_founders'
  );
});

test('unresolved pool policy blocks distributions rather than choosing a state split', () => {
  const s = create({ policy: {} });

  errorCode(
    () => s.simulatePoolDistribution({
      distributionId: 'sim_q',
      periodStart: '2026-01-01T00:00:00.000Z',
      periodEnd: '2026-04-01T00:00:00.000Z',
    }),
    'POOL_POLICY_UNRESOLVED'
  );
});

test('snapshot is detached and frozen and contains no provider-verification claim', () => {
  const s = create();
  activate(s, 'a');

  const r = s.getSnapshot();

  assert.equal(Object.isFrozen(r.members[0]), true);
  assert.throws(() => r.members.push({}));
  assert.equal(r.providerVerified, false);
  assert.equal(r.databaseVerified, false);
  assert.equal(r.productionVerified, false);
});

test('real IDs, undocumented fields, fractional dollars and invalid states are rejected', () => {
  const s = create();

  errorCode(
    () => s.registerMember({
      memberId: 'real_uuid',
      membershipType: 'founder',
      state: 'FL',
    }),
    'INVALID_MODEL_ID'
  );

  errorCode(
    () => s.registerMember({
      memberId: 'sim_a',
      membershipType: 'regular',
      state: 'XX',
    }),
    'INVALID_STATE'
  );

  errorCode(
    () => s.registerMember({
      memberId: 'sim_a',
      membershipType: 'regular',
      state: 'FL',
      email: 'secret',
    }),
    'INVALID_SANDBOX_INPUT'
  );

  register(s, 'a');

  errorCode(
    () => payment(s, 'a', 'enrollment', 25.5),
    'INVALID_AMOUNT'
  );
});

test('strict dates and clock movement prevent ambiguous time inputs', () => {
  errorCode(
    () => create({
      startAt: '2026-02-30T00:00:00.000Z',
    }),
    'INVALID_MODEL_TIME'
  );

  const s = create();

  errorCode(
    () => s.advanceTo({
      at: '2025-01-01T00:00:00.000Z',
    }),
    'CLOCK_BACKWARDS'
  );
});

test('bounded fixture runner distinguishes expected error, failure and no execution', () => {
  const r = runFinancialSandbox({
    commands: [
      {
        operation: 'register_member',
        input: {
          memberId: 'sim_a',
          membershipType: 'regular',
          state: 'FL',
        },
      },
      {
        operation: 'record_payment',
        input: {
          paymentId: 'sim_wrong',
          memberId: 'sim_a',
          kind: 'enrollment',
          amountCents: 100,
          currency: 'usd',
        },
        expectError: 'INVALID_ENROLLMENT_PAYMENT',
      },
    ],
  });

  assert.equal(r.status, 'PASS');
  assert.equal(r.productionVerified, false);

  const f = runFinancialSandbox({
    commands: [{
      operation: 'register_member',
      input: {
        memberId: 'sim_a',
        membershipType: 'regular',
        state: 'FL',
      },
      expectError: 'FOUNDER_STATE_FULL',
    }],
  });

  assert.equal(f.status, 'FAIL');

  errorCode(
    () => runFinancialSandbox({
      commands: Array(501).fill({}),
    }),
    'MODEL_COMMAND_LIMIT'
  );

  errorCode(
    () => runFinancialSandbox({
      commands: [{ operation: 'fetch', input: {} }],
    }),
    'UNKNOWN_MODEL_OPERATION'
  );
});

test('pool division keeps cent remainder uncommitted instead of inventing fractions', () => {
  const s = create();

  for (let f = 0; f < 3; f++) {
    activate(s, 'f' + f, 'founder');

    for (let i = 0; i < 4; i++) {
      activate(s, `r${f}_${i}`, 'regular', 'f' + f);
    }
  }

  activate(s, 'extra', 'regular', 'f0');
  s.advanceTo({ at: '2026-04-01T00:00:00.000Z' });

  const r = s.simulatePoolDistribution({
    distributionId: 'sim_remainder',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-04-01T00:00:00.000Z',
  });

  assert.equal(r.contributedCents, 2600);
  assert.equal(r.shareCents, 866);
  assert.equal(r.remainderCents, 2);
  assert.equal(s.getSnapshot().totals.poolUncommittedCents, 2);
});

test('monthly allocation conserves cents while bonus liabilities remain separately visible', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 10; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  const r = s.getSnapshot();
  const t = r.totals;

  const commissions = r.awards
    .filter(a => ['direct', 'second_level'].includes(a.kind))
    .reduce((sum, a) => sum + a.amountCents, 0);

  assert.equal(
    commissions +
      t.companyAllocatedCents +
      t.unallocatedReferralCents +
      t.poolContributedCents,
    t.monthlyCollectedCents
  );

  assert.equal(t.bonusLiabilityCents, 10000);

  assert.equal(
    t.modelCashCents + t.simulatedPaidCents,
    t.enrollmentCollectedCents +
      t.founderCollectedCents +
      t.monthlyCollectedCents
  );
});

test('independent model instances never share members, balances or awards', () => {
  const one = create();
  const two = create();

  activate(one, 'a');

  assert.equal(two.getSnapshot().members.length, 0);
  assert.equal(two.getSnapshot().totals.modelCashCents, 0);

  register(two, 'a', 'founder');

  assert.equal(two.getMember('sim_a').membershipType, 'founder');
  assert.equal(one.getMember('sim_a').membershipType, 'regular');
});

test('self-referral and nonexistent sponsors fail without creating a member', () => {
  const s = create();

  errorCode(
    () => register(s, 'self', 'regular', 'self'),
    'REFERRAL_CYCLE'
  );

  errorCode(
    () => register(s, 'orphan', 'regular', 'missing'),
    'MODEL_MEMBER_NOT_FOUND'
  );

  assert.equal(s.getSnapshot().members.length, 0);
});

test('inactive direct sponsor is not skipped or replaced by an active grandparent', () => {
  const s = create();

  activate(s, 'root', 'founder');
  register(s, 'parent', 'regular', 'root');
  activate(s, 'payer', 'regular', 'parent');

  const r = s.getSnapshot();

  assert.equal(
    r.awards.filter(a => a.kind === 'direct').length,
    0
  );
  assert.equal(
    r.awards.find(a => a.kind === 'second_level').memberId,
    'sim_root'
  );
  assert.equal(r.totals.unallocatedReferralCents, 700);
  assert.equal(r.totals.companyAllocatedCents, 1000);
});

test('repeating failed-month commands do not multiply arrears or remove recruits', () => {
  const s = create();

  activate(s, 'parent', 'founder');
  activate(s, 'a', 'regular', 'parent');
  register(s, 'child', 'regular', 'a');

  s.advanceTo({ at: '2026-02-10T00:00:00.000Z' });

  for (let i = 0; i < 3; i++) {
    s.recordFailedMonthly({
      memberId: 'sim_a',
      period: '2026-02',
    });
  }

  assert.equal(s.getMember('sim_a').arrearsCents, 2000);
  assert.deepEqual(
    s.getMember('sim_a').missedPeriods,
    ['2026-02']
  );
  assert.equal(s.getMember('sim_child').referrerId, 'sim_a');
  assert.equal(
    s.getSnapshot().totals.monthlyCollectedCents,
    2000
  );
});

test('a paid period cannot be marked missed and future monthly prepayment is blocked', () => {
  const s = create();
  activate(s, 'a');

  const before = s.getSnapshot();

  errorCode(
    () => s.recordFailedMonthly({
      memberId: 'sim_a',
      period: '2026-01',
    }),
    'PAID_PERIOD_CONFLICT'
  );

  errorCode(
    () => payment(s, 'a', 'monthly', 2000, ['2026-02'], 'future'),
    'FUTURE_PERIOD'
  );

  assert.deepEqual(s.getSnapshot(), before);
});

test('arrears replay canonicalizes period order and never duplicates recovered-month contributions', () => {
  const s = create();
  activate(s, 'a');

  s.advanceTo({ at: '2026-03-10T00:00:00.000Z' });

  for (const period of ['2026-02', '2026-03']) {
    s.recordFailedMonthly({
      memberId: 'sim_a',
      period,
    });
  }

  payment(s, 'a', 'arrears', 4000, ['2026-03', '2026-02']);

  const repeat = payment(
    s,
    'a',
    'arrears',
    4000,
    ['2026-02', '2026-03']
  );

  assert.equal(repeat.duplicate, true);
  assert.equal(
    s.getSnapshot().totals.monthlyCollectedCents,
    6000
  );
  assert.equal(s.getSnapshot().totals.poolContributedCents, 600);
  assert.equal(s.getMember('sim_a').arrearsCents, 0);
});

test('different payment IDs cannot charge a second enrollment or founder purchase', () => {
  for (const [id, kind, amount, code] of [
    ['a', 'regular', 2500, 'INVALID_ENROLLMENT_PAYMENT'],
    ['f', 'founder', 100000, 'INVALID_FOUNDER_PAYMENT'],
  ]) {
    const s = create();
    activate(s, id, kind);

    const before = s.getSnapshot();

    errorCode(
      () => payment(
        s,
        id,
        kind === 'founder' ? 'founder' : 'enrollment',
        amount,
        [],
        'again'
      ),
      code
    );

    assert.deepEqual(s.getSnapshot(), before);
  }
});

test('a payout request identifier cannot be rebound to another award', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-02-09T00:00:00.000Z' });

  const awards = s.getSnapshot().awards.filter(
    a => a.kind === 'direct'
  );

  s.simulatePayout({
    requestId: 'sim_request',
    awardId: awards[0].id,
  });

  const before = s.getSnapshot();

  errorCode(
    () => s.simulatePayout({
      requestId: 'sim_request',
      awardId: awards[1].id,
    }),
    'PAYOUT_REPLAY_CONFLICT'
  );

  assert.deepEqual(s.getSnapshot(), before);
});

test('inactive regular recipient cannot receive a matured commission despite four recruits', () => {
  const s = create();
  activate(s, 'a');

  for (let i = 0; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'a');
  }

  s.advanceTo({ at: '2026-02-10T00:00:00.000Z' });

  s.recordFailedMonthly({
    memberId: 'sim_a',
    period: '2026-02',
  });

  const award = s.getSnapshot().awards.find(
    a => a.kind === 'direct'
  );

  assert.ok(
    award.eligibility.blockers.includes('MEMBERSHIP_INACTIVE')
  );

  errorCode(
    () => s.simulatePayout({
      requestId: 'sim_inactive',
      awardId: award.id,
    }),
    'MODEL_PAYOUT_BLOCKED'
  );

  assert.equal(s.getSnapshot().totals.simulatedPaidCents, 0);
});

test('bonus awards retain the 30-day hold and cannot be paid twice', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 10; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  const award = s.getSnapshot().awards.find(
    a => a.kind === 'bonus'
  );

  assert.equal(award.amountCents, 10000);
  assert.ok(
    award.eligibility.blockers.includes('THIRTY_DAY_HOLD')
  );

  s.advanceTo({ at: '2026-02-09T00:00:00.000Z' });

  const input = {
    requestId: 'sim_bonus_payout',
    awardId: award.id,
  };

  assert.equal(s.simulatePayout(input).amountCents, 10000);
  assert.equal(s.simulatePayout(input).duplicate, true);
  assert.equal(
    s.getSnapshot().totals.simulatedPaidCents,
    10000
  );
});

test('each missing model policy assumption independently blocks pool closing', () => {
  for (const field of [
    'qualification',
    'holdStart',
    'poolSplit',
    'poolAnchor',
  ]) {
    const s = create({
      policy: { ...policy, [field]: null },
    });

    const before = s.getSnapshot();

    errorCode(
      () => s.simulatePoolDistribution({
        distributionId: 'sim_q',
        periodStart: '2026-01-01T00:00:00.000Z',
        periodEnd: '2026-04-01T00:00:00.000Z',
      }),
      'POOL_POLICY_UNRESOLVED'
    );

    assert.deepEqual(s.getSnapshot(), before);
  }
});

test('pool contribution timing follows payment time, with quarter end excluded', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-04-01T00:00:00.000Z' });

  for (const period of ['2026-02', '2026-03']) {
    s.recordFailedMonthly({
      memberId: 'sim_r0',
      period,
    });
  }

  payment(s, 'r0', 'arrears', 4000, ['2026-02', '2026-03']);

  const first = s.simulatePoolDistribution({
    distributionId: 'sim_q1',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-04-01T00:00:00.000Z',
  });

  assert.equal(first.contributedCents, 800);
  assert.equal(first.shareCents, 800);

  s.advanceTo({ at: '2026-07-01T00:00:00.000Z' });

  const second = s.simulatePoolDistribution({
    distributionId: 'sim_q2',
    periodStart: '2026-04-01T00:00:00.000Z',
    periodEnd: '2026-07-01T00:00:00.000Z',
  });

  assert.equal(second.contributedCents, 400);
  assert.equal(second.shareCents, 400);
  assert.equal(s.getSnapshot().totals.poolAwardedCents, 1200);
});

test('no eligible founders blocks distribution without consuming contributed cents', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 3; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-04-01T00:00:00.000Z' });

  const before = s.getSnapshot();

  errorCode(
    () => s.simulatePoolDistribution({
      distributionId: 'sim_none',
      periodStart: '2026-01-01T00:00:00.000Z',
      periodEnd: '2026-04-01T00:00:00.000Z',
    }),
    'NO_ELIGIBLE_MODEL_FOUNDERS'
  );

  assert.deepEqual(s.getSnapshot(), before);
  assert.equal(s.getSnapshot().totals.poolUncommittedCents, 600);
});

test('new founder pool awards have their own hold before a simulated payout', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-04-01T00:00:00.000Z' });

  s.simulatePoolDistribution({
    distributionId: 'sim_q',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-04-01T00:00:00.000Z',
  });

  const award = s.getSnapshot().awards.find(
    a => a.kind === 'founder_pool'
  );

  assert.equal(award.amountCents, 800);
  assert.equal(
    award.eligibility.releaseAt,
    '2026-05-01T00:00:00.000Z'
  );

  errorCode(
    () => s.simulatePayout({
      requestId: 'sim_poolpay',
      awardId: award.id,
    }),
    'MODEL_PAYOUT_BLOCKED'
  );

  s.advanceTo({ at: '2026-04-30T23:59:59.999Z' });

  assert.equal(
    s.payoutEligibility({ awardId: award.id }).eligible,
    false
  );

  s.advanceTo({ at: '2026-05-01T00:00:00.000Z' });

  assert.equal(
    s.simulatePayout({
      requestId: 'sim_poolpay',
      awardId: award.id,
    }).amountCents,
    800
  );
});

test('pool IDs cannot switch periods and off-anchor periods cannot be closed', () => {
  const s = create();
  activate(s, 'f', 'founder');

  for (let i = 0; i < 4; i++) {
    activate(s, 'r' + i, 'regular', 'f');
  }

  s.advanceTo({ at: '2026-07-01T00:00:00.000Z' });

  const first = {
    distributionId: 'sim_q',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-04-01T00:00:00.000Z',
  };

  s.simulatePoolDistribution(first);

  const before = s.getSnapshot();

  errorCode(
    () => s.simulatePoolDistribution({
      ...first,
      periodStart: '2026-04-01T00:00:00.000Z',
      periodEnd: '2026-07-01T00:00:00.000Z',
    }),
    'POOL_REPLAY_CONFLICT'
  );

  errorCode(
    () => s.simulatePoolDistribution({
      distributionId: 'sim_wrong',
      periodStart: '2026-02-01T00:00:00.000Z',
      periodEnd: '2026-05-01T00:00:00.000Z',
    }),
    'INVALID_POOL_PERIOD'
  );

  assert.deepEqual(s.getSnapshot(), before);
});

test('runner continues after an expected rejection and later commands see unchanged state', () => {
  const r = runFinancialSandbox({
    startAt,
    policy,
    commands: [
      {
        operation: 'register_member',
        input: {
          memberId: 'sim_a',
          membershipType: 'regular',
          state: 'FL',
        },
      },
      {
        operation: 'record_payment',
        input: {
          paymentId: 'sim_bad',
          memberId: 'sim_a',
          kind: 'enrollment',
          amountCents: 1,
          currency: 'usd',
        },
        expectError: 'INVALID_ENROLLMENT_PAYMENT',
      },
      {
        operation: 'record_payment',
        input: {
          paymentId: 'sim_good',
          memberId: 'sim_a',
          kind: 'enrollment',
          amountCents: 2500,
          currency: 'usd',
        },
      },
    ],
  });

  assert.equal(r.status, 'PASS');
  assert.equal(r.results.length, 3);
  assert.equal(r.snapshot.totals.paymentCount, 1);
  assert.equal(r.snapshot.totals.enrollmentCollectedCents, 2500);
  assert.equal(r.snapshot.totals.poolContributedCents, 0);
});

test('runner errors, wrong expected codes and unsupported commands do not become passes', () => {
  for (const expectError of [undefined, 'FOUNDER_STATE_FULL']) {
    const command = {
      operation: 'register_member',
      input: {
        memberId: 'bad',
        membershipType: 'regular',
        state: 'FL',
      },
    };

    if (expectError) command.expectError = expectError;

    const r = runFinancialSandbox({
      commands: [command],
    });

    assert.equal(r.status, 'FAIL');
    assert.equal(r.snapshot.members.length, 0);
    assert.equal(r.results[0].errorCode, 'INVALID_MODEL_ID');
  }

  errorCode(
    () => runFinancialSandbox({
      commands: [{
        operation: 'register_member',
        input: {},
        expectError: 123,
      }],
    }),
    'INVALID_EXPECTATION'
  );

  errorCode(
    () => runFinancialSandbox({
      commands: [{
        operation: 'send_money',
        input: {},
      }],
    }),
    'UNKNOWN_MODEL_OPERATION'
  );
});

test('runner permits exactly 500 bounded commands and rejects command 501', () => {
  const command = {
    operation: 'advance_to',
    input: { at: '2026-01-01T00:00:00.000Z' },
  };

  const result = runFinancialSandbox({
    commands: Array.from({ length: 500 }, () => command),
  });

  assert.equal(result.results.length, 500);
  assert.equal(result.status, 'PASS');

  errorCode(
    () => runFinancialSandbox({
      commands: Array.from({ length: 501 }, () => command),
    }),
    'MODEL_COMMAND_LIMIT'
  );
});

test('unsupported model policies, anchors and payment inputs fail without live approvals', () => {
  errorCode(
    () => create({
      policy: {
        ...policy,
        qualification: 'all_signups',
      },
    }),
    'INVALID_MODEL_POLICY'
  );

  errorCode(
    () => create({
      policy: {
        ...policy,
        poolAnchor: '2026-01-10T00:00:00.000Z',
      },
    }),
    'INVALID_POOL_ANCHOR'
  );

  const s = create();
  register(s, 'a');

  const before = s.getSnapshot();

  for (const input of [
    {
      paymentId: 'sim_p',
      memberId: 'sim_a',
      kind: 'enrollment',
      amountCents: 2500,
      currency: 'USD',
    },
    {
      paymentId: 'sim_p',
      memberId: 'sim_a',
      kind: 'wire',
      amountCents: 2500,
      currency: 'usd',
    },
  ]) {
    errorCode(
      () => s.recordPayment(input),
      'INVALID_MODEL_PAYMENT'
    );
  }

  errorCode(
    () => payment(
      s,
      'a',
      'monthly',
      4000,
      ['2026-01', '2026-01']
    ),
    'DUPLICATE_PERIOD'
  );

  assert.deepEqual(s.getSnapshot(), before);
});