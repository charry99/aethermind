# Security Summary

Verdict to date: **PASS WITH FINDINGS** (Phase 16 independent audit). This is an
internal independent-style audit with reproduced attacks, not external certification.

## Controls verified
- Passwords: PBKDF2 600k total work (chained 100k chunks for Workers WebCrypto cap),
  legacy hashes rehash on login, common-password denylist, timing-equalized login
- Sessions: HttpOnly Secure SameSite=Lax cookie, hashes only server-side, CSRF double-submit,
  logout/rotate/revoke-all, session list/revoke, no token in localStorage
- MFA: TOTP RFC 6238, replay blocked, secret AES-GCM encrypted, recovery codes hashed single-use
- Lockout: account + email/IP + IP scopes, 5 failures/15 min, 429 with Retry-After
- Authorization: role gates, viewer/auditor read-only, platform-admin DB-only,
  API keys scoped and revoked on suspension/demotion, demo read-only
- Tenant isolation: composite FKs, cross-tenant access returns 403/404 invisible
- Injection/XSS: parameterized SQL, CSP script-src 'self', no inline handlers, output encoding
- SSRF: HTTPS only, private/link-local/metadata blocked incl. IPv6 mapped/NAT64/6to4/Teredo,
  DNS public-address assertion, no redirects, response size cap, secret refs org-bound
- Jobs: atomic claim, fencing tokens, stale-worker writes rejected, emergency-stop guards
- Ledger: balanced journals, duplicate settlement index, settlement needs approved mission
- Evidence: hash chain with sequence continuity, concurrent append retry
- Headers: CSP, HSTS, X-Frame-Options DENY, COOP/CORP, Permissions-Policy on API and assets

## High findings fixed in Phase 16 (live retested)
1. Integration secret exfiltration via unbound credential ref + fixture bypass
2. License self-grant to Enterprise by org admin
3. Local server emergency stop broken
4. External evidence append race losing records
5. Negotiation execute ignoring cancel/emergency mid-fetch

## Open risks (buyer must close before production)
- No live email delivery, so new unverified users can still sign in
- Bearer token still returned for API migration; style-attr unsafe-inline remains
- Per-isolate rate limiting, no verified Cloudflare WAF rules
- DNS TOCTOU on Workers (no IP pinning), A2A JWS and MCP OAuth not implemented
- Evidence chain has no external anchor; tail truncation undetectable alone
- Edition-cap check-then-insert races, refund-claim leak, frontend 3D cleanup gaps
- npm dependency audit blocked, not claimed clean. No monitoring live yet (Phase 19 local)
