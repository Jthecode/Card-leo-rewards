# Card Leo Rewards — Platform Testing Guide

**File 145 — Final testing and verification**  
**Tester:** Gillian  
**Environment:** Dedicated staging deployment  
**Document date:** December 7, 2026

## 1. Purpose and scope

The Testing Center provides an administrator-controlled way to create synthetic
member accounts, assign sponsors, simulate payments, inspect commissions, test
membership changes and export financial scenario evidence.

The scenario uses persisted staging member records and simulated financial
events. Payments, commissions, founder-pool distributions and payouts are
calculated by the isolated financial model. The browser can display individual
test member dashboards and rewards using these simulated results.

Testing results must be identified as simulated. Actual Stripe collection,
Access Perks and Travel eligibility, provider settlement, card funding, email
delivery and PostgreSQL financial settlement require separate verification.

## 2. Staging preparation — deployment administrator

Complete this section before handing the Testing Center to Gillian.

- Create a separate Supabase project and a dedicated HTTPS staging deployment.
- Use schema-only initialization. Do not copy real member data or credentials.
- Apply the required database migrations in order, 001 through 009, including
  the financial procedures in 008 and Testing Center tables in 009.
- Verify that the staging signups schema supports the current member API.
  The checked-in migrations alone do not define all required signup fields
  and secure session columns. In particular, the original status constraint
  does not include pending. Reconcile the staging schema with the current
  application schema before enabling testing.
- Keep financial processing and real payouts disabled for synthetic testing.
- Create a verified staging administrator login for Gillian with member,
  referral, reward and audit permissions.

Use the staging server environment variables below. Replace the placeholders
with the actual staging project references and service credential.

| Variable | Staging value |
| --- | --- |
| CARDLEO_TESTING_ENABLED | true |
| CARDLEO_FINANCIAL_TESTER_ENABLED | true |
| CARDLEO_TEST_SUPABASE_PROJECT_REF | Staging project reference |
| CARDLEO_PRODUCTION_SUPABASE_PROJECT_REF | Different production project reference |
| SUPABASE_URL | https://STAGING_PROJECT_REF.supabase.co |
| SUPABASE_SERVICE_ROLE_KEY | Staging server credential |
| CARDLEO_TEST_SITE_URL | Dedicated HTTPS staging origin |
| CARDLEO_SITE_URL | Same staging origin |

All additional configured Supabase URLs and application origins must match
the dedicated staging environment. Remove Access, Lithic and Resend credentials
from this deployment. Keep ACCESS_AMT_ENABLED and LITHIC_ENABLED false.
Stripe credentials are optional for synthetic testing. If used for separate
price diagnostics, only test-mode credentials are accepted.

Keep CARDLEO_TESTING_ENABLED false or absent on the production deployment.

### Database preflight

In the dedicated staging SQL editor, inspect the schema and configuration:

```sql
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'signups'
order by ordinal_position;

select id, enabled, project_reference
from public.clr_testing_configuration where id = 1;

select id, financial_processing_enabled, expected_stripe_livemode, payouts_enabled
from public.clr_program_configuration where id = 1;
```

Ensure signups supports first_name, last_name, full_name, email, state, agreed,
status = pending, source, signup_page, password_hash, referral_code,
portal_user_id, portal_login_url, a persistent session_token column and
session_expires_at. These are required by the interactive creation and login
paths. Verify the schema before proceeding.

Only in a fresh, dedicated staging project, after verifying its identity and
schema, set the staging configuration. Replace YOUR_STAGE_PROJECT_REF with
that project's actual reference. Never change the mode of a populated ledger.

```sql
begin;

update public.clr_program_configuration
set financial_processing_enabled = false,
    expected_stripe_livemode = false,
    payouts_enabled = false
where id = 1;

update public.clr_testing_configuration
set enabled = true,
    project_reference = 'YOUR_STAGE_PROJECT_REF'
where id = 1;

commit;
```

Re-run the configuration queries and verify that the reference matches the
environment and that both financial processing and payouts are disabled.

## 3. Gillian — open the Testing Center

1. Open the staging site's /admin/index.html and sign in.
2. Open /admin/financial-tester.html.
3. Select **Run diagnostics**.
4. Confirm that Interactive testing reports READY before proceeding.
5. Enter a descriptive New scenario name and select **Create scenario**.

Scenarios are scoped to their creating administrator. The Testing Center
supports 50 accounts per creation batch, up to 500 account slots per scenario,
and a maximum of 500 saved financial commands per scenario.

## 4. Create and access test members

1. Under Create test members, choose First slot 1.
2. Choose Number of accounts 50, First name prefix Test Member, Last name QA,
   state FL and membership Regular.
3. Select **Create test accounts**.
4. Save the generated email and temporary password for each account securely
   before refreshing or leaving the page. They are displayed in the current
   session. Keep passwords out of exported reports and screenshots.
5. Confirm 50 individual profiles and distinct referral codes.
6. Use a separate browser profile or private window to open the member's
   staging /login.html. Log in using the generated credentials.
7. View /portal/index.html and /portal/rewards.html. Confirm the simulation
   designation and the selected member's own profile and results.

Assign all sponsor relationships from the administrator's **Assign referral**
control before recording payments or creating downstream relationships.
The roster may display referral URLs. Public referral-link signup and sharing
are intentionally disabled in the synthetic staging workflow.

Use fresh scenarios for independent cases below. Create only the required
number of accounts in each scenario.

## 5. Financial rules used by the simulation

| Operation | Expected amount |
| --- | ---: |
| One-time regular enrollment | $25 |
| Monthly membership | $20 |
| Card Leo allocation per successful monthly payment | $10 |
| Direct referral allocation | $7 |
| Second-level referral allocation | $1 |
| Single founder-pool contribution | $2 |
| Recruitment bonus per 10 qualifying personal recruits | $100 |
| Lifetime founder purchase | $1,000 |
| Founder monthly dues | $0 |
| Two missed monthly payments | $40 arrears |

The $25 enrollment alone creates no commission, pool contribution or active
benefits. The $20 monthly payment requires enrollment for regular members.
Missing or ineligible sponsor allocations remain unallocated in the model.

The simulation uses the first successful monthly payment to qualify a personal
recruit, a 30-day hold beginning at award creation, a four-qualified-personal-
recruit payout gate, and one equal split among eligible founders. Its three-
month pool period is anchored to the first UTC day of the scenario creation
month. These assumptions are test policy and require separate live-policy
approval. Founder purchases do not generate monthly referral allocations.

## 6. Scenario A — referral chain

Create four regular accounts A, B, C and D. Assign links in this order:

1. Referring member A, referred member B.
2. Referring member B, referred member C.
3. Referring member C, referred member D.

Under Simulate membership activity, run $25 enrollment and $20 monthly payment
for each member in A, B, C, D order. Choose the billing month of the simulated
clock. For each member, refresh results, load their profile and verify their
dashboard and rewards page.

| Member | Direct earnings | Second level | Total earned |
| --- | ---: | ---: | ---: |
| A | $7 | $1 | $8 |
| B | $7 | $1 | $8 |
| C | $7 | $0 | $7 |
| D | $0 | $0 | $0 |

Expected total collected $180, company monthly allocation $40, pool $8,
commissions $23, unallocated referrals $9. No third-level commission.

## 7. Scenario B — five direct and five second-level referrals

Create 11 regular accounts, A through K. Assign A as sponsor of B, C, D, E
and F. Then assign G to B, H to C, I to D, J to E and K to F.

Activate all accounts in sponsor-first order with enrollment and the first
monthly payment. Refresh results and verify the individual accounts.

| Member | Direct earnings | Second level | Total earned |
| --- | ---: | ---: | ---: |
| A | $35 | $5 | $40 |
| B through F, each | $7 | $0 | $7 |
| G through K, each | $0 | $0 | $0 |

Expected total $495 collected, $110 company monthly allocation, $22 pool,
$75 commissions and $13 unallocated referrals. All 11 accounts are active
in the simulation.

## 8. Scenario C — recruitment bonus

Create a sponsor and 20 regular recruits. Assign all 20 directly to the
sponsor. Activate the sponsor, then activate recruits one at a time.

| Qualified personal recruits | Direct earned | Bonus earned | Total |
| --- | ---: | ---: | ---: |
| 9 | $63 | $0 | $63 |
| 10 | $70 | $100 | $170 |
| 11 | $77 | $100 | $177 |
| 20 | $140 | $200 | $340 |

Check that a renewal adds a monthly commission but does not count as a new
personal recruit. Confirm the bonus remains $200 at 20 qualified recruits.

## 9. Scenario D — failed payment and reactivation

Activate a regular sponsored member and their recruit. Advance the scenario
clock to the 10th UTC of the following month and run Failed monthly payment
for that billing month. Advance to the 10th UTC of the second following
month and record the second failed payment.

Verify suspended simulated membership, benefits disabled, two missed months,
$40 arrears, and the original sponsor and recruit relationships. Run
**Pay simulated arrears** and confirm active membership, no missed months,
zero arrears, $40 additional collected dues and $4 additional pool contribution.

## 10. Scenario E — founder membership and payout eligibility

Create one founder and four regular recruits. Assign the sponsor before
payments. Run the $1,000 founder payment, then activate one recruit.

Verify lifetime founder membership, zero monthly charge, no allocations from
the founder purchase, and a $7 direct commission from the recruit.

Select the $7 reward award. Choose **Check eligibility**. Fewer than four
qualified personal recruits and the 30-day hold block payout. Activate the
remaining three recruits. Check eligibility again, noting releaseAt in the
result. Advance the simulated UTC clock to immediately before releaseAt
and confirm the hold still applies. Advance to releaseAt and confirm eligibility.

Select **Simulate payout** for the chosen award. Verify $7 simulated paid,
and that executing another payout for the same award cannot pay it twice.

## 11. Scenario F — national quarterly founder pool

Create two founders, one in FL and one in GA, and eight regular recruits.
Assign four recruits directly to each founder. Pay the two $1,000 founder
purchases, then activate all eight recruits in the initial scenario month.

The initial pool contains $16. Use the first day of the scenario creation
month as Period start (UTC) and the first day three months later as Period
end (UTC, exclusive). For example, a December 2026 scenario uses December 1,
2026 through March 1, 2027.

Try distribution before the period ends and confirm rejection. Advance the
clock to the period end and select **Simulate pool distribution**.
Verify $16 awarded in total and $8 in founder-pool earnings per founder,
with $0 uncommitted. Distribution creates reward awards which remain subject
to payout eligibility. A repeat distribution for the same period cannot
create another pool award.

## 12. Evidence, reset and troubleshooting

- Select **Refresh results** after each operation.
- Use **Load member profile** to inspect payment history, referrals, awards
  and held, available and paid simulated balances.
- Select **Export scenario JSON** and retain the downloaded file with
  screenshots of the scenario and selected member profiles.
- If a request fails or times out, retry using the same operation fields
  in the same browser session. Inspect saved results before creating a new
  request. If member credentials were lost, use fresh, unused slots.
- For TESTING_DISABLED, verify the staging environment flag.
- For TESTING_DATABASE_DISABLED or TESTING_DATABASE_MISMATCH, verify the
  staging project and configuration row.
- For TESTING_FINANCE_MODE_INVALID, verify test mode and disabled payouts.
- For ADMIN_PERMISSION_REQUIRED, check the staging administrator's permissions.
- For login or schema errors, confirm persistent session columns, signup status
  constraints and the registered active scenario.
- Complete pending operations, export evidence, confirm the archive checkbox
  and select **Archive scenario**. Archive preserves records for review and
  ends the scenario's member login and mutation access.

## 13. Automated test commands and latest results

Run from the project root after dependencies are installed:

```sh
npm ci
node --test tests/testing-*.test.mjs
npm test
npm run audit:finance
```

The December 7, 2026 local verification produced these results:

| Suite | Passed | Failed |
| --- | ---: | ---: |
| Testing Center tests | 63 | 0 |
| Complete local test suite | 1632 | 2 |

The full suite failures are:

- tests/financial-source-audit.test.mjs — a current source inventory status
  is NOT_VERIFIED where the existing assertion expects BLOCKED.
- tests/legacy-history.test.mjs — an existing portal history panel/script
  assertion fails after the portal loading changes.

Resolve and re-run these checks before treating the full suite as passing.
The financial source audit can report unresolved findings even when the
automated tests pass. These results are local fixture-based evidence.

## 14. Acceptance record — complete during staging testing

Record the staging environment, deployed version, scenario ID, tester, UTC
date, expected result, actual result, PASS/FAIL/BLOCKED/NOT_RUN and evidence
file for each case.

| Acceptance item | Staging status |
| --- | --- |
| 50 distinct accounts created | NOT_RUN |
| Separate member browser logins | NOT_RUN |
| Referral chain and sponsor assignments | NOT_RUN |
| Five direct and five second-level commissions | NOT_RUN |
| Repeated $100 recruitment bonus | NOT_RUN |
| Enrollment and monthly allocation | NOT_RUN |
| Failed payments and $40 reactivation | NOT_RUN |
| Founder lifetime membership | NOT_RUN |
| Payout qualification and hold | NOT_RUN |
| Quarterly founder pool | NOT_RUN |
| Duplicate payment and payout handling | NOT_RUN |
| Export and scenario archive | NOT_RUN |
| Production regression and deployment isolation | NOT_RUN |
| Separate provider integration tests | NOT_RUN |

**Tester sign-off:** ____________________  
**Engineering review:** ____________________  
**Date:** ____________________  
**Open defects / release decision:** ____________________

The sign-off must reflect the actual results and retained evidence. The
Testing Center export identifies model results, simulated payments and
unverified live providers. Production readiness requires a separate release
review with live-policy approval, corrected schema, passing regression tests
and independently verified provider workflows.