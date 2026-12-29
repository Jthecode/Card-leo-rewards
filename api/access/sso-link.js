/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 2 — api/access/sso-link.js
 * ============================================================================
 *
 * ACCESS DEVELOPMENT
 * PRODUCTION ACCESS PERKS SINGLE SIGN-ON LINK
 *
 * Supported methods:
 *
 * GET  /api/access/sso-link
 * POST /api/access/sso-link
 *
 * Production configuration:
 *
 * Organization Customer Identifier: 2002479
 * Program Customer Identifier:      200783
 *
 * Production endpoint:
 *
 * https://cardleo.accessperks.com/director
 *
 * CVT authentication:
 *
 * SHA-256 (OCID-PCID-MCID)
 *
 * All authentication, membership eligibility checks,
 * Access enrollment verification, CVT generation and
 * production URL validation are handled by sso.js.
 *
 * This endpoint returns JSON instead of automatically
 * redirecting the member.
 *
 * SECURITY
 *
 * - Authenticated Card Leo members only.
 * - Active regular memberships supported.
 * - Verified lifetime Founder memberships supported.
 * - Confirmed Access OPEN status required.
 * - No caller-supplied member identifiers.
 * - No cached authentication tokens.
 * - No stored SSO launch URLs.
 * - No exposed provider credentials.
 * - Production Access Deals site only.
 * ============================================================================
 */

import {
  createAccessSsoHandler,
} from "./sso.js";


/* ============================================================================
   ACCESS PERKS SSO LINK HANDLER

   Reuse the production SSO implementation from File 1.

   linkOnly: true

   Returns the authenticated Access Perks launch URL
   as a JSON response for use throughout the member portal.
============================================================================ */

const accessSsoLinkHandler = createAccessSsoHandler({

  linkOnly: true,

});


/* ============================================================================
   DEFAULT VERCEL API EXPORT
============================================================================ */

export default accessSsoLinkHandler;