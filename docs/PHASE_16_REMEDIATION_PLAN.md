# Phase 16 Remediation Plan / Risk Register
## Before any production/sale claim (blockers)
Deploy Phase 16 fixes to staging (fresh backup, live attack retest) — Highs are live on d51c7307 until then. Email verification + password reset/change + MFA; PBKDF2 600k with per-hash iterations; HttpOnly cookie session or nonce CSP without unsafe-inline; global rate limiting + per-account lockout; atomic edition-cap inserts; refund-claim expiry/reaper; evidence external anchoring; independent external audit; monitoring/alerting; real-GPU + D1 load test; dependency advisory verification in CI.
## Next phase scope
Webhook callback public raw-body route; A2A JWS + MCP OAuth; one real sandbox external agent exchange before any live compatibility claim; cursor pagination + totals; frontend 3D teardown/pointercancel; job runner/cron for dead-letter recovery; backup schedule/retention/encryption.
## Risk register
R1 secret exfiltration (fixed local, live until deploy) High. R2 license bypass (fixed local) High. R3 account pre-hijacking/no reset Medium. R4 XSS→token theft (no sink found) Medium. R5 cap races Medium. R6 DNS TOCTOU Medium. R7 evidence rewrite without anchor Medium. R8 D1 capacity unmeasured Medium.
Production-readiness: NOT READY. Staging/simulation scope: PASS WITH FINDINGS after local fixes.
